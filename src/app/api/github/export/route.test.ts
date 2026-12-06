import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  GITHUB_EXPORT_MANIFEST_PATH,
  serializeGitHubExportManifest,
} from "@/lib/gen/export/github-tree-plan";

const getCurrentUser = vi.hoisted(() => vi.fn());
const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
const parseCodeFilesFromFilesJson = vi.hoisted(() => vi.fn());
const buildPortableExportProject = vi.hoisted(() => vi.fn());
const getProjectByIdForOwner = vi.hoisted(() => vi.fn());
const getProjectData = vi.hoisted(() => vi.fn());
const saveProjectData = vi.hoisted(() => vi.fn());
const loadProjectExportMedia = vi.hoisted(() => vi.fn());
const loadProjectProviderOrigin = vi.hoisted(() => vi.fn());
const trackSiteDownload = vi.hoisted(() => vi.fn());

vi.mock("@/lib/analytics/track-site-download", () => ({ trackSiteDownload }));

vi.mock("@/lib/auth/auth", () => ({
  getCurrentUser,
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

vi.mock("@/lib/tenant", () => ({
  getEngineChatByIdForRequest,
}));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  getVersionById,
}));

vi.mock("@/lib/gen/version-manager", () => ({
  parseCodeFilesFromFilesJson,
}));

vi.mock("@/lib/gen/export/build-portable-export-project", () => ({
  buildPortableExportProject,
}));

vi.mock("@/lib/db/services/projects", () => ({
  getProjectByIdForOwner,
  getProjectData,
  saveProjectData,
}));
vi.mock("@/lib/projects/project-export-media", () => ({
  loadProjectExportMedia,
  loadProjectProviderOrigin,
}));

const { GET, POST } = await import("./route");

type TreeEntry = {
  path: string;
  mode: "100644";
  type: "blob";
  sha: string | null;
};

function deletionEntry(path: string): TreeEntry {
  return { path, mode: "100644", type: "blob", sha: null };
}

type GitHubState = {
  truncated?: boolean;
  tree?: Array<{ path: string; type: "blob" | "tree" | "commit"; sha?: string }>;
  blobs?: Record<string, string>;
  /** Repo exists but has no commits: Git Data endpoints answer 409 until seeded. */
  empty?: boolean;
  /** Repo does not exist yet: `GET /repos/alice/site` is 404 until created. */
  missingRepo?: boolean;
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installGitHubMock(state: GitHubState = {}) {
  const recorded: {
    tree: TreeEntry[] | null;
    blobs: string[];
    seedPath: string | null;
    repoCreated: boolean;
  } = {
    tree: null,
    blobs: [],
    seedPath: null,
    repoCreated: false,
  };
  let blobSeq = 0;
  let hasCommits = !state.empty;
  let repoExists = !state.missingRepo;
  const repoResponse = {
    full_name: "alice/site",
    html_url: "https://github.com/alice/site",
    default_branch: "main",
  };

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    const pathname = new URL(url).pathname
      .replace(/^\/+/, "")
      .replace(/^repos\/alice\//i, "repos/alice/");

    if (method === "GET" && pathname === "repos/alice/site") {
      if (!repoExists) return jsonResponse({ message: "Not Found" }, 404);
      return jsonResponse(repoResponse);
    }

    if (method === "POST" && pathname === "user/repos") {
      repoExists = true;
      recorded.repoCreated = true;
      return jsonResponse(repoResponse, 201);
    }

    const contentsPut = pathname.match(/^repos\/alice\/site\/contents\/(.+)$/);
    if (method === "PUT" && contentsPut) {
      hasCommits = true;
      recorded.seedPath = decodeURIComponent(contentsPut[1]);
      return jsonResponse({ commit: { sha: "commit-base" } }, 201);
    }

    if (method === "GET" && pathname === "repos/alice/site/git/refs/heads/main") {
      if (!hasCommits) return jsonResponse({ message: "Git Repository is empty." }, 409);
      return jsonResponse({ object: { sha: "commit-base" } });
    }

    if (method === "GET" && pathname === "repos/alice/site/git/commits/commit-base") {
      return jsonResponse({ sha: "commit-base", tree: { sha: "tree-base" } });
    }

    if (method === "GET" && pathname === "repos/alice/site/git/trees/tree-base") {
      return jsonResponse({
        tree: state.tree ?? [],
        truncated: Boolean(state.truncated),
      });
    }

    const blobGet = pathname.match(/^repos\/alice\/site\/git\/blobs\/([^/]+)$/);
    if (method === "GET" && blobGet) {
      const content = state.blobs?.[blobGet[1]];
      if (content == null) return jsonResponse({ message: "Not Found" }, 404);
      return jsonResponse({
        content: Buffer.from(content, "utf8").toString("base64"),
        encoding: "base64",
      });
    }

    if (method === "POST" && pathname === "repos/alice/site/git/blobs") {
      if (!hasCommits) return jsonResponse({ message: "Git Repository is empty." }, 409);
      const body = JSON.parse(String(init?.body ?? "{}")) as { content?: string };
      recorded.blobs.push(body.content ?? "");
      blobSeq += 1;
      return jsonResponse({ sha: `blob-${blobSeq}` });
    }

    if (method === "POST" && pathname === "repos/alice/site/git/trees") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { tree?: TreeEntry[] };
      recorded.tree = body.tree ?? [];
      return jsonResponse({ sha: "tree-new" });
    }

    if (method === "POST" && pathname === "repos/alice/site/git/commits") {
      return jsonResponse({ sha: "commit-new", tree: { sha: "tree-new" } });
    }

    if (method === "PATCH" && pathname === "repos/alice/site/git/refs/heads/main") {
      return jsonResponse({ object: { sha: "commit-new" } });
    }

    return jsonResponse({ message: `Unhandled ${method} ${url}` }, 500);
  });

  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, recorded };
}

function exportRequest(overrides: Record<string, unknown> = {}): NextRequest {
  return new NextRequest("http://localhost/api/github/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: "chat_1",
      versionId: "ver_1",
      repo: "alice/site",
      ...overrides,
    }),
  });
}

describe("POST /api/github/export", () => {
  it("sends the original imported bytes in GitHub blobs, preserving text", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "public/logo.png", content: "base64:iVBORwD/", language: "binary" },
      { path: "public/binary.txt", content: "base64:AP8BgA==", language: "binary" },
      { path: "README.md", content: "base64:YWJj", language: "text" },
    ]);
    const { recorded } = installGitHubMock();
    const response = await POST(exportRequest());
    expect(response.status).toBe(200);
    expect(recorded.blobs.map((content) => Buffer.from(content, "base64"))).toContainEqual(Buffer.from([137, 80, 78, 71, 0, 255]));
    expect(recorded.blobs.map((content) => Buffer.from(content, "base64"))).toContainEqual(Buffer.from([0, 255, 1, 128]));
    expect(recorded.blobs.map((content) => Buffer.from(content, "base64").toString("utf8"))).toContain("base64:YWJj");
  });
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue({
      id: "user_1",
      github_token: "ghp_test",
      github_username: "alice",
    });
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1", project_id: "proj_1" });
    getProjectByIdForOwner.mockResolvedValue({ id: "proj_1" });
    getProjectData.mockResolvedValue(null);
    saveProjectData.mockResolvedValue(undefined);
    loadProjectExportMedia.mockResolvedValue([]);
    loadProjectProviderOrigin.mockResolvedValue(null);
    getVersionById.mockResolvedValue({ id: "ver_1", chat_id: "chat_1", files_json: "[]" });
    parseCodeFilesFromFilesJson.mockReturnValue([
      { path: "app/page.tsx", content: "raw", language: "tsx" },
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exports an empty file instead of dropping it", async () => {
    buildPortableExportProject.mockResolvedValue([
      {
        path: "app/page.tsx",
        content: "export default function Page(){ return null; }",
        language: "tsx",
      },
      { path: "public/.gitkeep", content: "", language: "text" },
    ]);
    const { recorded } = installGitHubMock();

    const res = await POST(exportRequest());

    expect(res.status).toBe(200);
    expect(
      recorded.tree?.some(
        (entry) => entry.path === "public/.gitkeep" && "sha" in entry && entry.sha,
      ),
    ).toBe(true);
    expect(recorded.tree?.some((entry) => entry.path === GITHUB_EXPORT_MANIFEST_PATH)).toBe(true);
  });

  it("seeds a brand-new empty repository before uploading, instead of failing on 409", async () => {
    buildPortableExportProject.mockResolvedValue([
      {
        path: "app/page.tsx",
        content: "export default function Page(){ return null; }",
        language: "tsx",
      },
      { path: "README.md", content: "# Sajt", language: "markdown" },
    ]);
    const { fetchMock, recorded } = installGitHubMock({ missingRepo: true, empty: true });

    const res = await POST(exportRequest());
    const body = (await res.json()) as { success: boolean; created: boolean; commitSha: string };

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.created).toBe(true);
    expect(recorded.repoCreated).toBe(true);
    // The seed is one of OUR export files (never GitHub's placeholder README)
    // and never the manifest, which must only exist as part of a full export.
    const exportedPaths = recorded.tree?.map((entry) => entry.path) ?? [];
    expect(recorded.seedPath).not.toBeNull();
    expect(recorded.seedPath).not.toBe(GITHUB_EXPORT_MANIFEST_PATH);
    expect(exportedPaths).toContain(recorded.seedPath);
    // The export commit sits on top of the seed commit on the default branch.
    const commitCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/repos/alice/site/git/commits") &&
        (init?.method || "GET").toUpperCase() === "POST",
    );
    const commitBody = JSON.parse(String(commitCall?.[1]?.body ?? "{}")) as { parents?: string[] };
    expect(commitBody.parents).toEqual(["commit-base"]);
    // The owner-transfer package adds its guide/env.example; the project files
    // and the manifest must be in the tree regardless.
    expect(exportedPaths).toEqual(
      expect.arrayContaining([GITHUB_EXPORT_MANIFEST_PATH, "README.md", "app/page.tsx"]),
    );
  });

  it("deletes a previous manifest path that disappeared from the current export", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    const { recorded } = installGitHubMock({
      tree: [
        { path: "app/page.tsx", type: "blob", sha: "sha-page" },
        { path: "app/old.tsx", type: "blob", sha: "sha-old" },
        { path: "LICENSE", type: "blob", sha: "sha-license" },
        { path: GITHUB_EXPORT_MANIFEST_PATH, type: "blob", sha: "sha-manifest" },
      ],
      blobs: {
        "sha-manifest": serializeGitHubExportManifest([
          "app/page.tsx",
          "app/old.tsx",
          GITHUB_EXPORT_MANIFEST_PATH,
        ]),
      },
    });

    const res = await POST(exportRequest());

    expect(res.status).toBe(200);
    expect(recorded.tree).toEqual(expect.arrayContaining([deletionEntry("app/old.tsx")]));
    expect(recorded.tree?.find((entry) => entry.path === "app/old.tsx")).toEqual(
      deletionEntry("app/old.tsx"),
    );
    expect(recorded.tree?.some((entry) => entry.path === "LICENSE" && entry.sha === null)).toBe(
      false,
    );
  });

  it("skips a stale manifest path that is already gone from the base tree", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    const { recorded } = installGitHubMock({
      tree: [
        { path: "app/page.tsx", type: "blob", sha: "sha-page" },
        { path: GITHUB_EXPORT_MANIFEST_PATH, type: "blob", sha: "sha-manifest" },
      ],
      blobs: {
        "sha-manifest": serializeGitHubExportManifest([
          "app/page.tsx",
          "app/already-gone.tsx",
          GITHUB_EXPORT_MANIFEST_PATH,
        ]),
      },
    });

    const res = await POST(exportRequest());

    expect(res.status).toBe(200);
    expect(recorded.tree?.find((entry) => entry.path === "app/already-gone.tsx")).toBeUndefined();
    expect(recorded.tree?.filter((entry) => entry.sha === null)).toEqual([]);
    expect(recorded.tree?.some((entry) => entry.path === GITHUB_EXPORT_MANIFEST_PATH)).toBe(true);
  });

  it("preserves a user file that is not in the previous Sajtmaskin manifest", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    const { recorded } = installGitHubMock({
      tree: [
        { path: "app/page.tsx", type: "blob", sha: "sha-page" },
        { path: "notes.md", type: "blob", sha: "sha-notes" },
        { path: "README.md", type: "blob", sha: "sha-readme" },
        { path: ".github/workflows/ci.yml", type: "blob", sha: "sha-ci" },
      ],
    });

    const res = await POST(exportRequest());

    expect(res.status).toBe(200);
    expect(recorded.tree?.filter((entry) => entry.sha === null)).toEqual([]);
    expect(recorded.tree?.some((entry) => entry.path === "notes.md")).toBe(false);
  });

  it("fails closed when the existing GitHub tree is truncated", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    const { recorded } = installGitHubMock({
      truncated: true,
      tree: [{ path: "app/page.tsx", type: "blob", sha: "sha-page" }],
    });

    const res = await POST(exportRequest());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/too large to export safely/);
    expect(recorded.tree).toBeNull();
  });

  it.each([
    { chatId: "x".repeat(129) },
    { versionId: "x".repeat(129) },
    { repo: "x".repeat(257) },
    { projectId: "x".repeat(129) },
  ])("rejects oversized export identifiers before ownership lookup", async (overrides) => {
    const res = await POST(exportRequest(overrides));

    expect(res.status).toBe(400);
    expect(getEngineChatByIdForRequest).not.toHaveBeenCalled();
  });

  it("does not expose unexpected export failures", async () => {
    buildPortableExportProject.mockRejectedValueOnce(
      new Error("postgres://secret-user:secret-pass@internal-host/export"),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const res = await POST(exportRequest());
      const body = await res.json();

      expect(res.status).toBe(500);
      expect(body).toEqual({
        success: false,
        error: "GitHub-exporten misslyckades. Försök igen senare.",
      });
      expect(JSON.stringify(body)).not.toContain("secret-pass");
    } finally {
      error.mockRestore();
    }
  });

  it("deletes a previous manifest file so a directory can occupy the same path", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "docs/guide.md", content: "# Guide\n", language: "markdown" },
    ]);
    const { recorded } = installGitHubMock({
      tree: [
        { path: "docs", type: "blob", sha: "sha-docs" },
        { path: GITHUB_EXPORT_MANIFEST_PATH, type: "blob", sha: "sha-manifest" },
      ],
      blobs: {
        "sha-manifest": serializeGitHubExportManifest(["docs", GITHUB_EXPORT_MANIFEST_PATH]),
      },
    });

    const res = await POST(exportRequest());

    expect(res.status).toBe(200);
    expect(recorded.tree).toEqual(
      expect.arrayContaining([
        deletionEntry("docs"),
        expect.objectContaining({ path: "docs/guide.md", type: "blob" }),
      ]),
    );
    expect(recorded.tree?.find((entry) => entry.path === "docs")).toEqual(deletionEntry("docs"));
  });

  it("refuses a file/directory swap that would delete a user-owned path", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "docs/guide.md", content: "# Guide\n", language: "markdown" },
    ]);
    const { recorded } = installGitHubMock({
      tree: [{ path: "docs", type: "blob", sha: "sha-docs" }],
    });

    const res = await POST(exportRequest());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/file\/directory swap/);
    expect(recorded.tree).toBeNull();
  });

  it("requires the optional project scope to belong to the user and chat", async () => {
    getProjectByIdForOwner.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(exportRequest({ projectId: "foreign_project" }));

    expect(res.status).toBe(404);
    expect(loadProjectExportMedia).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a project that is owned by the user but belongs to another chat", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "different_project",
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(exportRequest({ projectId: "proj_1" }));

    expect(res.status).toBe(404);
    expect(loadProjectExportMedia).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "https://kund.sites.sajtmaskin.se",
    "https://kund.sites.sajtmaskin.se.",
    "https://sajtmaskin.se.",
    "https://sajtmaskin.vercel.app.",
  ])("rejects the Sajtmaskin destination canonical %s", async (siteUrl) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(exportRequest({ siteUrl }));

    expect(res.status).toBe(400);
    expect(getEngineChatByIdForRequest).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([{}, { projectId: "proj_1" }])(
    "uploads project media for both implicit and explicit project scope %j",
    async (scope) => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      loadProjectExportMedia.mockResolvedValue([
        {
          id: 9,
          originalName: "hero.png",
          mimeType: "image/png",
          body: png,
          sourceUrls: ["https://blob.example/hero.png"],
        },
      ]);
      buildPortableExportProject.mockResolvedValue([
        {
          path: "app/page.tsx",
          content: "export default function Page(){ return null; }",
          language: "tsx",
        },
      ]);
      const { recorded } = installGitHubMock();

      const res = await POST(exportRequest(scope));
      const responseBody = await res.json();

      expect(res.status).toBe(200);
      expect(responseBody.mediaCount).toBe(1);
      expect(getProjectByIdForOwner).toHaveBeenCalledWith(
        "proj_1",
        expect.objectContaining({ userId: "user_1" }),
      );
      expect(loadProjectExportMedia).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "proj_1", userId: "user_1" }),
      );
      expect(recorded.blobs).toContain(png.toString("base64"));
      expect(recorded.tree).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "public/media/9-hero.png" })]),
      );
    },
  );

  it("requires a destination for the exact persisted provider origin", async () => {
    loadProjectProviderOrigin.mockResolvedValue("https://demo.vercel.app");
    buildPortableExportProject.mockResolvedValue([
      {
        path: "app/sitemap.ts",
        content: 'export default () => [{ url: "https://demo.vercel.app/" }];',
        language: "ts",
      },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(exportRequest());

    expect(res.status).toBe(400);
    expect(loadProjectProviderOrigin).toHaveBeenCalledWith({
      chatId: "chat_1",
      versionId: "ver_1",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects an implicit project scope the current user no longer owns", async () => {
    getProjectByIdForOwner.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(exportRequest());

    expect(res.status).toBe(404);
    expect(loadProjectExportMedia).not.toHaveBeenCalled();
    expect(loadProjectProviderOrigin).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats the connected login case-insensitively when creating the repo", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    const { fetchMock, recorded } = installGitHubMock({ missingRepo: true, empty: true });

    const res = await POST(exportRequest({ repo: "Alice/site" }));

    expect(res.status).toBe(200);
    expect(recorded.repoCreated).toBe(true);
    const createUrls = fetchMock.mock.calls
      .filter(([, init]) => (init?.method || "GET").toUpperCase() === "POST")
      .map(([url]) => String(url));
    expect(createUrls.some((url) => url.includes("/orgs/"))).toBe(false);
  });

  it("creates the repo under an organisation when the owner is another login", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method || "GET").toUpperCase();
      if (method === "GET") return jsonResponse({ message: "Not Found" }, 404);
      return jsonResponse({ message: "Forbidden" }, 403);
    });
    vi.stubGlobal("fetch", fetchMock);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await POST(exportRequest({ repo: "acme/site" }));
    } finally {
      error.mockRestore();
    }

    const createCall = fetchMock.mock.calls.find(
      ([, init]) => (init?.method || "GET").toUpperCase() === "POST",
    );
    expect(new URL(String(createCall?.[0])).pathname).toBe("/orgs/acme/repos");
  });

  it("remembers the exported repo on the project for the next export", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    installGitHubMock();

    const res = await POST(exportRequest());

    expect(res.status).toBe(200);
    expect(saveProjectData).toHaveBeenCalledWith({
      project_id: "proj_1",
      meta_patch: {
        githubExport: expect.objectContaining({
          repo: "alice/site",
          repoUrl: "https://github.com/alice/site",
          commitSha: "commit-new",
          versionId: "ver_1",
        }),
      },
    });
  });

  it("keeps a landed export successful when remembering the repo fails", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    installGitHubMock();
    saveProjectData.mockRejectedValueOnce(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const res = await POST(exportRequest());
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.repo).toBe("alice/site");
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("H17: counts only a landed export as a GitHub download", async () => {
    buildPortableExportProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    installGitHubMock({
      truncated: true,
      tree: [{ path: "app/page.tsx", type: "blob", sha: "sha-page" }],
    });
    expect((await POST(exportRequest())).status).toBe(409);
    expect(trackSiteDownload).not.toHaveBeenCalled();

    installGitHubMock();
    const request = exportRequest();
    expect((await POST(request)).status).toBe(200);
    expect(trackSiteDownload).toHaveBeenCalledTimes(1);
    expect(trackSiteDownload).toHaveBeenCalledWith(request, "github", "user_1");
  });
});

describe("GET /api/github/export", () => {
  function lastExportRequest(chatId = "chat_1"): NextRequest {
    return new NextRequest(
      `http://localhost/api/github/export?chatId=${encodeURIComponent(chatId)}`,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue({ id: "user_1", github_token: null, github_username: null });
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1", project_id: "proj_1" });
    getProjectByIdForOwner.mockResolvedValue({ id: "proj_1" });
  });

  it("returns the repo the project was last exported to", async () => {
    getProjectData.mockResolvedValue({
      meta: {
        palette: { primary: "#000" },
        githubExport: {
          repo: "alice/site",
          repoUrl: "https://github.com/alice/site",
          commitSha: "commit-new",
          versionId: "ver_1",
          at: "2026-11-11T10:00:00.000Z",
        },
      },
    });

    const res = await GET(lastExportRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.lastExport).toMatchObject({ repo: "alice/site" });
    expect(getProjectByIdForOwner).toHaveBeenCalledWith(
      "proj_1",
      expect.objectContaining({ userId: "user_1" }),
    );
  });

  it("returns null when the project was never exported", async () => {
    getProjectData.mockResolvedValue({ meta: { palette: {} } });

    const body = await (await GET(lastExportRequest())).json();

    expect(body).toEqual({ success: true, lastExport: null });
  });

  it("requires a signed-in user", async () => {
    getCurrentUser.mockResolvedValue(null);

    const res = await GET(lastExportRequest());

    expect(res.status).toBe(401);
    expect(getEngineChatByIdForRequest).not.toHaveBeenCalled();
  });

  it("does not read another tenant's project", async () => {
    getEngineChatByIdForRequest.mockResolvedValue(null);

    const res = await GET(lastExportRequest("foreign_chat"));

    expect(res.status).toBe(404);
    expect(getProjectData).not.toHaveBeenCalled();
  });
});
