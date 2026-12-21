import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Version } from "@/lib/db/chat-repository-pg";
import { getLatestVersion, getPreferredVersion } from "@/lib/db/chat-repository-pg";
import { runQuickEdit } from "@/lib/gen/quick-edit";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { BASE_OPS, buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { resetChatGenerationLocksForTests } from "@/lib/gen/stream/generation-lock";

const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());
const runLlmFixer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: Request, _key: string, handler: () => unknown) => handler(),
}));
vi.mock("@/lib/tenant", () => ({
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest: vi.fn(),
}));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  acquireVersionLease: vi.fn(),
  releaseVersionLease: vi.fn(),
  addAssistantMessageAndCreateDraftVersion: vi.fn(),
  updateVersionPreviewUrl: vi.fn(),
  getLatestVersion: vi.fn(),
  getPreferredVersion: vi.fn(),
}));
vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFilesSnapshot: vi.fn(),
  parseCodeFilesFromFilesJson: vi.fn(),
}));
vi.mock("@/lib/gen/quick-edit", () => ({ runQuickEdit: vi.fn() }));
vi.mock("@/lib/gen/preview/preview-session", () => ({ startPreviewSession: vi.fn(), tryPatchPreviewSession: vi.fn() }));
// Tripwire: the switch must never reach the model fixer.
vi.mock("@/lib/gen/autofix/llm-fixer", () => ({ runLlmFixer }));

import { POST } from "./route";
import {
  acquireVersionLease,
  addAssistantMessageAndCreateDraftVersion,
  releaseVersionLease,
} from "@/lib/db/chat-repository-pg";
import { tryPatchPreviewSession } from "@/lib/gen/preview/preview-session";
import { runQuickEdit as runRealQuickEdit } from "@/lib/gen/quick-edit/service";
import { QuickEditBaseChangedError } from "@/lib/gen/quick-edit/types";

const REVISION = "1".repeat(32);
// p2 carries marquee from its code; p1 gets parallax at 0.35.
const SKETCH = buildSketch([
  ...BASE_OPS,
  { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: true, level: 0.35 },
  { op: "set_effect", partId: "p1", effect: "scroll-reveal", enabled: true },
]);
const EFFECTS = renderSiteEffectsModule(SKETCH);
const PAGE = { path: "app/page.tsx", content: "export default function Page() { return <main />; }\n", language: "tsx" };

function baseVersion(overrides: Partial<Version> = {}): Version {
  return { id: "v1", chat_id: "chat-1", lifecycle_stage: "design", files_revision: REVISION, ...overrides } as Version;
}

function givenBase(files: { path: string; content: string; language: string }[], version = baseVersion()) {
  vi.mocked(getEngineVersionForChatByIdForRequest).mockResolvedValue(
    { version } as NonNullable<Awaited<ReturnType<typeof getEngineVersionForChatByIdForRequest>>>,
  );
  vi.mocked(getPreferredVersion).mockResolvedValue(version);
  vi.mocked(getLatestVersion).mockResolvedValue(version);
  vi.mocked(getVersionFilesSnapshot).mockResolvedValue(
    { files, filesRevision: version.files_revision } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>,
  );
}

function send(body: unknown) {
  return POST(
    new Request("http://localhost/api/engine/chats/chat-1/site-effects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ chatId: "chat-1" }) },
  );
}

const SWITCH_REVEAL_OFF = {
  baseVersionId: "v1",
  baseFilesRevision: REVISION,
  engineLatestKnownVersionId: "v1",
  change: { kind: "effect", part: "p1", effect: "scroll-reveal", enabled: false },
};

describe("POST site-effects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetChatGenerationLocksForTests();
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat-1", project_id: "proj-1" });
    vi.mocked(runQuickEdit).mockResolvedValue({
      ok: true, versionId: "v2", filesRevision: "2".repeat(32), messageId: "m2", changedPaths: [SITE_EFFECTS_PATH],
      structuralChange: false, previewUrl: null, previewSessionId: null, lifecycleToken: null, previewMode: "patched", previewError: null,
    });
  });

  it("hands one replace_content op on lib/site-effects.ts to the quick-edit lane, with a Swedish summary", async () => {
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: EFFECTS, language: "ts" }]);
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true, versionId: "v2", changed: 1, summary: "Tona in vid scroll av på del p1",
      undo: { kind: "effect", part: "p1", effect: "scroll-reveal", enabled: true },
    });
    expect(runQuickEdit).toHaveBeenCalledOnce();
    const call = vi.mocked(runQuickEdit).mock.calls[0][0];
    expect(call).toMatchObject({ chatId: "chat-1", baseFilesRevision: REVISION, appProjectId: "proj-1", requirePreferredBase: true });
    expect(call.ops).toHaveLength(1);
    expect(call.ops[0]).toMatchObject({ kind: "replace_content", path: SITE_EFFECTS_PATH });
    const op = call.ops[0] as { content: string };
    expect(op.content.split("\n").filter((line, index) => line !== EFFECTS.split("\n")[index])).toEqual([
      '    { part: "p1", effect: "scroll-reveal", enabled: false, level: null },',
    ]);
    expect(call.guardSyntax).toBeUndefined();
    // F5 on #2254: the toggle is our change, never the customer's own save (G6).
    expect(call.customerFiles).toBeUndefined();
    expect(runLlmFixer).not.toHaveBeenCalled();
  });

  it("answers 404 and reads nothing for a chat outside the caller's account", async () => {
    getEngineChatByIdForRequest.mockResolvedValue(null);
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(404);
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it("answers 404 for a base version that is not in the caller's chat", async () => {
    vi.mocked(getEngineVersionForChatByIdForRequest).mockResolvedValue(null);
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(404);
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown key", { ...SWITCH_REVEAL_OFF, ops: [] }],
    ["an unknown key in the change", { ...SWITCH_REVEAL_OFF, change: { ...SWITCH_REVEAL_OFF.change, level: 1 } }],
    ["an unknown effect", { ...SWITCH_REVEAL_OFF, change: { ...SWITCH_REVEAL_OFF.change, effect: "wobble" } }],
    ["an unknown motion level", { ...SWITCH_REVEAL_OFF, change: { kind: "motion", motion: "wild" } }],
    ["a part id outside the file's alphabet", { ...SWITCH_REVEAL_OFF, change: { ...SWITCH_REVEAL_OFF.change, part: "p1\" }" } }],
    ["no base revision", { baseVersionId: "v1", engineLatestKnownVersionId: "v1", change: SWITCH_REVEAL_OFF.change }],
    ["no known version (the client must say which version it shows)", { baseVersionId: "v1", baseFilesRevision: REVISION, change: SWITCH_REVEAL_OFF.change }],
  ])("rejects %s with 400", async (_name, body) => {
    const response = await send(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: "Invalid body" });
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it("answers 409 for a stale base revision and a stale view, and saves nothing", async () => {
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: EFFECTS, language: "ts" }]);
    const staleRevision = await send({ ...SWITCH_REVEAL_OFF, baseFilesRevision: "9".repeat(32) });
    expect(staleRevision.status).toBe(409);
    expect(await staleRevision.json()).toMatchObject({ reason: "stale_base_revision", baseFilesRevision: REVISION });

    vi.mocked(getPreferredVersion).mockResolvedValue(baseVersion({ id: "v3" }));
    const staleView = await send({ ...SWITCH_REVEAL_OFF, engineLatestKnownVersionId: "v2" });
    expect(staleView.status).toBe(409);
    expect(await staleView.json()).toMatchObject({ reason: "stale_base_version", serverPreferredVersionId: "v3" });
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it.each([
    ["the known version differs from the base", { ...SWITCH_REVEAL_OFF, engineLatestKnownVersionId: "v2" }, "v1"],
    ["the base is an older version than the chat's head", SWITCH_REVEAL_OFF, "v3"],
  ])("answers 409 stale_base_version and saves nothing when %s", async (_name, body, head) => {
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: EFFECTS, language: "ts" }]);
    vi.mocked(getPreferredVersion).mockResolvedValue(baseVersion({ id: head }));
    const response = await send(body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "stale_base_version", serverPreferredVersionId: head });
    expect(runQuickEdit).not.toHaveBeenCalled();
    expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
  });

  describe("conflicts inside the real quick-edit lane", () => {
    beforeEach(() => {
      vi.mocked(runQuickEdit).mockImplementation(runRealQuickEdit);
      vi.mocked(releaseVersionLease).mockResolvedValue(undefined as unknown as Awaited<ReturnType<typeof releaseVersionLease>>);
      givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: EFFECTS, language: "ts" }]);
    });

    it("answers 409 stale_base_version without a saved version when the head moved before the save", async () => {
      vi.mocked(acquireVersionLease).mockResolvedValue({ runId: "lease" } as Awaited<ReturnType<typeof acquireVersionLease>>);
      vi.mocked(addAssistantMessageAndCreateDraftVersion).mockRejectedValue(new QuickEditBaseChangedError("stale_base_version"));
      const response = await send(SWITCH_REVEAL_OFF);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ ok: false, reason: "stale_base_version" });
      expect(vi.mocked(addAssistantMessageAndCreateDraftVersion).mock.calls[0][3]).toMatchObject({ requirePreferredQuickEditBase: true });
      expect(tryPatchPreviewSession).not.toHaveBeenCalled();
      expect(releaseVersionLease).toHaveBeenCalledWith("v1", "lease");
    });

    it("answers 409 base_busy, retryable, without a save when a verify or repair job holds the base", async () => {
      vi.mocked(acquireVersionLease).mockResolvedValue(null);
      const response = await send(SWITCH_REVEAL_OFF);
      expect(response.status).toBe(409);
      expect(response.headers.get("Retry-After")).toBe("3");
      expect(await response.json()).toMatchObject({ ok: false, reason: "base_busy", retryable: true });
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
      expect(tryPatchPreviewSession).not.toHaveBeenCalled();
    });
  });

  it("answers 422 site_effects_unrecognized for a file with mixed line endings, whose undo could not give back its bytes", async () => {
    const lines = EFFECTS.split("\n");
    const mixed = lines.map((line, index) => (index < lines.length - 1 ? `${line}${index % 2 ? "\r\n" : "\n"}` : line)).join("");
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: mixed, language: "ts" }]);
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ reason: "site_effects_unrecognized" });
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it("has its own rate-limit bucket, below the default and in line with starting a preview session", async () => {
    const { RATE_LIMITS } = await vi.importActual<typeof import("@/lib/rate-limit")>("@/lib/rate-limit");
    expect(RATE_LIMITS["site-effects:apply"]).toEqual(RATE_LIMITS["preview-session:create"]);
    expect(RATE_LIMITS["site-effects:apply"].maxRequests).toBeLessThan(RATE_LIMITS.default.maxRequests);
  });

  it("answers 422 site_effects_unrecognized for a hand-edited effect file", async () => {
    const edited = EFFECTS.replace('effect: "scroll-reveal", enabled: true', 'effect: "scroll-reveal", enabled: !off');
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: edited, language: "ts" }]);
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ ok: false, reason: "site_effects_unrecognized" });
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it("answers 422 site_effects_missing, not 500, for a version built before the effect file existed", async () => {
    givenBase([PAGE]);
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, reason: "site_effects_missing" });
    expect(body.error).toContain("ingen effektfil");
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it("answers 422 site_effect_not_found when the part does not carry the effect", async () => {
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: EFFECTS, language: "ts" }]);
    const response = await send({ ...SWITCH_REVEAL_OFF, change: { ...SWITCH_REVEAL_OFF.change, part: "p9" } });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ reason: "site_effect_not_found" });
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it("answers 200 no_change without a new version when the effect is already in that state", async () => {
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: EFFECTS, language: "ts" }]);
    const response = await send({ ...SWITCH_REVEAL_OFF, change: { ...SWITCH_REVEAL_OFF.change, enabled: true } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, reason: "no_change", changed: 0, versionId: "v1" });
    const motion = await send({ ...SWITCH_REVEAL_OFF, change: { kind: "motion", motion: SKETCH.tokens.motion } });
    expect(await motion.json()).toMatchObject({ ok: true, reason: "no_change" });
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it("answers 409 in Swedish for an integrations version and saves nothing", async () => {
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: EFFECTS, language: "ts" }], baseVersion({ lifecycle_stage: "integrations" }));
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "integrations_base", error: expect.stringContaining("designläget") });
    expect(runQuickEdit).not.toHaveBeenCalled();
  });

  it.each([
    ["an effect on one part", { kind: "effect", part: "p1", effect: "scroll-parallax", enabled: false }],
    ["an effect on every part", { kind: "effect", part: null, effect: "marquee", enabled: false }],
    ["the site's motion", { kind: "motion", motion: "off" }],
  ])("switches %s through the real quick-edit lane and the undo gives back the exact original bytes", async (_name, change) => {
    vi.mocked(runQuickEdit).mockImplementation(runRealQuickEdit);
    vi.mocked(acquireVersionLease).mockResolvedValue({ runId: "lease" } as Awaited<ReturnType<typeof acquireVersionLease>>);
    vi.mocked(releaseVersionLease).mockResolvedValue(undefined as unknown as Awaited<ReturnType<typeof releaseVersionLease>>);
    vi.mocked(tryPatchPreviewSession).mockResolvedValue({
      ok: true, patchMode: "patched", previewUrl: "", previewSessionId: "s", lifecycleToken: "l",
    });
    const saved: string[] = [];
    vi.mocked(addAssistantMessageAndCreateDraftVersion).mockImplementation(async (_chatId, _summary, filesJson) => {
      saved.push(filesJson);
      const n = saved.length + 1;
      return { version: { id: `v${n}`, files_revision: String(n).repeat(32) }, message: { id: `m${n}` } } as Awaited<ReturnType<typeof addAssistantMessageAndCreateDraftVersion>>;
    });
    // Windows line endings must survive both edits too.
    const original = EFFECTS.replace(/\n/g, "\r\n");
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: original, language: "ts" }]);

    const switched = await send({ ...SWITCH_REVEAL_OFF, change });
    expect(switched.status).toBe(200);
    const first = await switched.json();
    expect(first).toMatchObject({ ok: true, versionId: "v2", changedFiles: [SITE_EFFECTS_PATH], previewMode: "patched" });
    expect(first.undo).not.toBeNull();
    const afterSwitch = JSON.parse(saved[0]) as { path: string; content: string }[];
    const switchedEffects = afterSwitch.find((file) => file.path === SITE_EFFECTS_PATH)!.content;
    expect(switchedEffects).not.toBe(original);
    expect(afterSwitch.find((file) => file.path === PAGE.path)!.content).toBe(PAGE.content);

    givenBase(afterSwitch.map((file) => ({ ...file, language: "ts" })), baseVersion({ id: "v2", files_revision: first.filesRevision }));
    const undone = await send({ baseVersionId: "v2", baseFilesRevision: first.filesRevision, engineLatestKnownVersionId: "v2", change: first.undo });
    expect(undone.status).toBe(200);
    const restored = JSON.parse(saved[1]) as { path: string; content: string }[];
    expect(Buffer.from(restored.find((file) => file.path === SITE_EFFECTS_PATH)!.content, "utf8").equals(Buffer.from(original, "utf8"))).toBe(true);
    expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledTimes(2);
    expect(vi.mocked(addAssistantMessageAndCreateDraftVersion).mock.calls[0][3]).toMatchObject({ editKind: "quick_edit" });
    expect(runLlmFixer).not.toHaveBeenCalled();
  });

  it("gives no undo for a site-wide switch over mixed states; the version restore is the way back", async () => {
    const mixed = renderSiteEffectsModule(buildSketch([
      ...BASE_OPS,
      { op: "add_part", kind: "component", title: "Omdömen", parentId: "p3", effects: [{ id: "marquee", origin: "source", enabled: false }] },
    ]));
    givenBase([PAGE, { path: SITE_EFFECTS_PATH, content: mixed, language: "ts" }]);
    const response = await send({ ...SWITCH_REVEAL_OFF, change: { kind: "effect", part: null, effect: "marquee", enabled: false } });
    expect(await response.json()).toMatchObject({ ok: true, changed: 1, undo: null, summary: "Rullande rad av på hela sajten" });
  });

  it("does not expose unexpected internal errors", async () => {
    getEngineChatByIdForRequest.mockRejectedValue(new Error("postgres://user:secret@private-db/internal"));
    const response = await send(SWITCH_REVEAL_OFF);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "Effect switch failed" });
  });
});

// Prov 9 (module diff): the switch adds no model SDK and no fixer to what the
// quick-edit route already loads. The quick-edit lane's own graph reaches them
// through the version repository (`chat-repository-pg` → `server-repair-budget`
// → `post-finalize-policies` → `server-verify` → repair loop and live review);
// that is code it loads and never calls on this path, so it is compared, not
// banned. The switch's own module loads none of it.
const SRC = path.resolve(__dirname, "../../../../../..");
const MODEL_PACKAGES = /^(ai|openai|@ai-sdk\/.+|@anthropic-ai\/.+|@google\/genai|@openrouter\/.+)$/;
const FORBIDDEN_FILES = [/[\\/]autofix[\\/]llm-fixer\.ts$/, /[\\/]autofix[\\/]llm-repair-gate\.ts$/];

function resolveLocal(fromFile: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? path.join(SRC, specifier.slice(2))
    : path.resolve(path.dirname(fromFile), specifier);
  const stem = base.replace(/\.(?:m?js)$/, "");
  for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mjs`, `${stem}.js`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Runtime imports only: `import type` and `export type` never load a module. */
function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
      const named = node.importClause?.namedBindings;
      const onlyTypes = !node.importClause?.name && named && ts.isNamedImports(named)
        && named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly);
      if (!onlyTypes) found.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Local files reached, and per file the packages it imports directly. */
function walk(entries: string[]): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (graph.has(file)) continue;
    const packages: string[] = [];
    graph.set(file, packages);
    for (const specifier of runtimeSpecifiers(file)) {
      if (specifier.startsWith("@/") || specifier.startsWith(".")) {
        const resolved = resolveLocal(file, specifier);
        if (resolved && /\.(?:tsx?|mjs|js)$/.test(resolved)) queue.push(resolved);
        continue;
      }
      if (specifier.startsWith("node:")) continue;
      const parts = specifier.split("/");
      packages.push(specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
    }
  }
  return graph;
}

function modelImports(graph: Map<string, string[]>, files: Iterable<string>): string[] {
  return [...files].flatMap((file) => (graph.get(file) ?? []).filter((name) => MODEL_PACKAGES.test(name))
    .map((name) => `${path.relative(SRC, file)} → ${name}`));
}

function forbiddenFiles(files: Iterable<string>): string[] {
  return [...files].filter((file) => FORBIDDEN_FILES.some((pattern) => pattern.test(file)));
}

describe("the switch's import graph (prov 9)", () => {
  const patchModule = path.join(SRC, "lib/gen/site-effects/patch.server.ts");
  const own = walk([patchModule]);
  const switchGraph = walk([path.join(__dirname, "route.ts")]);
  const quickEditGraph = walk([path.resolve(__dirname, "../quick-edit/route.ts")]);
  const added = [...switchGraph.keys()].filter((file) => !quickEditGraph.has(file));

  it("goes through the quick-edit lane and the marker module", () => {
    const rel = [...switchGraph.keys()].map((file) => path.relative(SRC, file).replace(/\\/g, "/"));
    expect(rel).toEqual(expect.arrayContaining([
      "lib/gen/quick-edit/service.ts",
      "lib/gen/site-effects/patch.server.ts",
      "lib/alina-library/sketch/markers.ts",
    ]));
  });

  it("the switch's own module loads no model SDK and no fixer at all", () => {
    expect(modelImports(own, own.keys())).toEqual([]);
    expect(forbiddenFiles(own.keys())).toEqual([]);
  });

  it("adds no model SDK and no fixer to what the quick-edit route already loads", () => {
    // The marker modules are already on the quick-edit lane since L4 PR G:
    // the version writer re-checks a sketch receipt after a repair (versions.ts).
    expect(added.map((file) => path.relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual([
      "app/api/engine/chats/[chatId]/site-effects/route.ts",
      "lib/gen/site-effects/patch.server.ts",
    ]);
    expect(modelImports(switchGraph, added)).toEqual([]);
    expect(forbiddenFiles(added)).toEqual([]);
  });

  it("the sketch receipt check the version writer pulls onto the quick-edit lane loads no model SDK and no fixer", () => {
    const receiptGraph = walk([path.join(SRC, "lib/gen/verify/sketch-parts.ts")]);
    const rel = [...receiptGraph.keys()].map((file) => path.relative(SRC, file).replace(/\\/g, "/")).sort();
    expect(rel).toEqual(expect.arrayContaining(["lib/alina-library/sketch/effects.ts", "lib/gen/verify/sketch-receipt.ts"]));
    expect(rel.every((file) => file.startsWith("lib/alina-library/") || file.startsWith("lib/gen/verify/sketch-"))).toBe(true);
    expect(modelImports(receiptGraph, receiptGraph.keys())).toEqual([]);
    expect(forbiddenFiles(receiptGraph.keys())).toEqual([]);
  });
});
