import { describe, expect, it, vi } from "vitest";

import {
  DESCRIPTION_MAX_CHARS,
  GROKBOT_COMMENT_MARKER,
  MIN_PR_AGE_MS,
  STATUS_CONTEXT,
  UsageError,
  buildDescription,
  buildStatusBody,
  parseCliArgs,
  resolveToken,
  run,
  truncateDescription,
} from "./post-buggranskning-status.mjs";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const NO_ENV: Record<string, string | undefined> = {};

function options(argv: string[], env = NO_ENV) {
  const parsed = parseCliArgs(argv, env);
  if (parsed.help) throw new Error("oväntad hjälp");
  return parsed;
}

function usageError(argv: string[], env = NO_ENV) {
  try {
    parseCliArgs(argv, env);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error(`förväntade UsageError för ${argv.join(" ")}`);
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Långt bak i tiden, så att tester utan egen klocka alltid ser en gammal PR. */
const CREATED_AT = "2026-01-01T00:00:00Z";
const CREATED_MS = Date.parse(CREATED_AT);
/** En klocka som står `ms` efter att PR:n skapades. */
const afterCreation = (ms: number) => () => CREATED_MS + ms;
const SUCCESS_ARGS = ["--pr", "7", "--sha", HEAD, "--state", "success", "--reviewer", "Opus"];

function openPull(head = HEAD, state = "open", createdAt = CREATED_AT) {
  return {
    state,
    head: { sha: head },
    base: { ref: "preview" },
    html_url: "https://github.com/Jakeminator123/sajtmaskin/pull/7",
    created_at: createdAt,
  };
}

type Post = { body: string; html_url: string };

/** Ger rätt sida ur en lista, som GitHub gör med per_page=100. */
function pageOf(items: Post[], href: string) {
  const page = Number(new URL(href).searchParams.get("page") ?? "1");
  return items.slice((page - 1) * 100, page * 100);
}

/**
 * Mockad fetch som besvarar PR-uppslag, de tre listorna där Grokbotten kan
 * ha skrivit (kommentarer, reviews, kodradskommentarer) och statusskrivning;
 * inget riktigt nätverk.
 */
function fakeGitHub({
  pull = openPull(),
  statusCode = 201,
  statusBody = { id: 1 } as unknown,
  comments = [] as Post[],
  reviews = [] as Post[],
  lineComments = [] as Post[],
  listCode = 200,
} = {}) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    const path = new URL(href).pathname;
    if (init?.method === "GET") {
      const list = path.endsWith("/issues/7/comments")
        ? comments
        : path.endsWith("/pulls/7/reviews")
          ? reviews
          : path.endsWith("/pulls/7/comments")
            ? lineComments
            : null;
      if (list) {
        return listCode === 200
          ? jsonResponse(200, pageOf(list, href))
          : jsonResponse(listCode, { message: "boom" });
      }
      if (/\/pulls\/\d+$/u.test(path)) return jsonResponse(200, pull);
    }
    if (init?.method === "POST" && href.includes("/statuses/")) {
      return jsonResponse(statusCode, statusBody);
    }
    throw new Error(`oväntat anrop ${init?.method} ${href}`);
  });
}

describe("truncateDescription", () => {
  it("keeps short text and collapses whitespace", () => {
    expect(truncateDescription("  Opus:\n inga   fynd ")).toBe("Opus: inga fynd");
  });

  it("truncates to the GitHub limit with an ellipsis, counting code points", () => {
    const long = "å".repeat(200);
    const result = truncateDescription(long);
    expect(Array.from(result)).toHaveLength(DESCRIPTION_MAX_CHARS);
    expect(result.endsWith("…")).toBe(true);
    const exact = "x".repeat(DESCRIPTION_MAX_CHARS);
    expect(truncateDescription(exact)).toBe(exact);
    expect(Array.from(truncateDescription("😀".repeat(150)))).toHaveLength(DESCRIPTION_MAX_CHARS);
  });
});

describe("buildDescription", () => {
  it("prefixes the reviewer and falls back to a default summary", () => {
    expect(buildDescription({ state: "success", reviewer: "Sonnet 5.5" })).toBe(
      "Sonnet 5.5: inga blockerande fynd",
    );
    expect(buildDescription({ state: "pending" })).toBe("granskning pågår");
    expect(
      buildDescription({ state: "failure", reviewer: "Opus", summary: "P1 src/a.ts:12" }),
    ).toBe("Opus: P1 src/a.ts:12");
  });
});

describe("parseCliArgs", () => {
  it("parses a success bound to an exact reviewed SHA", () => {
    const parsed = options([
      "--pr",
      "#42",
      "--sha",
      HEAD.toUpperCase(),
      "--state",
      "SUCCESS",
      "--reviewer",
      "Sonnet 5.5 (subagent)",
      "--summary",
      "Inga fynd över impact 2",
      "--url",
      "https://example.com/rapport",
    ]);
    expect(parsed).toMatchObject({
      pr: 42,
      sha: HEAD,
      state: "success",
      repository: "Jakeminator123/sajtmaskin",
      targetUrl: "https://example.com/rapport",
      dryRun: false,
      description: "Sonnet 5.5 (subagent): Inga fynd över impact 2",
    });
  });

  it("uses GITHUB_REPOSITORY and lets --repo win", () => {
    expect(options(["--sha", HEAD, "--state", "pending"], { GITHUB_REPOSITORY: "o/r" }).repository)
      .toBe("o/r");
    expect(
      options(["--sha", HEAD, "--state", "pending", "--repo", "x/y"], { GITHUB_REPOSITORY: "o/r" })
        .repository,
    ).toBe("x/y");
  });

  it("returns help without validating other flags", () => {
    expect(parseCliArgs(["--help"], NO_ENV)).toEqual({ help: true });
    expect(parseCliArgs(["-h"], NO_ENV)).toEqual({ help: true });
  });

  it.each([
    [[], "--state"],
    [["--state", "grön", "--sha", HEAD], "--state"],
    [["--state", "pending"], "--pr"],
    [["--state", "pending", "--pr", "0"], "--pr"],
    [["--state", "pending", "--pr", "12a"], "--pr"],
    [["--state", "pending", "--sha", "abc123"], "40 hextecken"],
    [["--state", "success", "--pr", "5", "--reviewer", "Opus"], "--sha"],
    [["--state", "success", "--sha", HEAD], "--reviewer"],
    [["--state", "failure", "--pr", "5", "--summary", "P1"], "--reviewer"],
    [["--state", "failure", "--pr", "5", "--reviewer", "Opus"], "--summary"],
    [["--state", "pending", "--sha", HEAD, "--reviewer", "x".repeat(61)], "högst 60"],
    [["--state", "pending", "--sha", HEAD, "--url", "inte en url"], "--url"],
    [["--state", "pending", "--sha", HEAD, "--url", "javascript:alert(1)"], "https://"],
    [["--state", "pending", "--sha", HEAD, "--repo", "bara-ett-namn"], "ägare/repo"],
    [["--state", "pending", "--sha", HEAD, "--okänd"], "ogiltigt argument"],
    [["--state", "pending", "--sha", HEAD, "extra"], "ogiltigt argument"],
    [["--state", "pending", "--pr"], "ogiltigt argument"],
  ])("rejects %j with a clear message", (argv, fragment) => {
    expect(usageError(argv as string[])).toContain(fragment);
  });
});

describe("buildStatusBody", () => {
  it("always uses the buggranskning context and omits an empty target_url", () => {
    expect(buildStatusBody({ state: "pending", description: "d", targetUrl: null })).toEqual({
      state: "pending",
      context: STATUS_CONTEXT,
      description: "d",
    });
    expect(
      buildStatusBody({ state: "failure", description: "d", targetUrl: "https://e.x/" }),
    ).toMatchObject({ context: "buggranskning", target_url: "https://e.x/" });
  });
});

describe("resolveToken", () => {
  it("prefers GITHUB_TOKEN, then GH_TOKEN, then gh auth token", () => {
    const runGh = vi.fn(() => "gh-token\n");
    expect(resolveToken({ GITHUB_TOKEN: "a", GH_TOKEN: "b" }, runGh)).toEqual({
      token: "a",
      source: "GITHUB_TOKEN",
    });
    expect(resolveToken({ GITHUB_TOKEN: " ", GH_TOKEN: "b" }, runGh)).toEqual({
      token: "b",
      source: "GH_TOKEN",
    });
    expect(runGh).not.toHaveBeenCalled();
    expect(resolveToken({}, runGh)).toEqual({ token: "gh-token", source: "gh auth token" });
    expect(runGh).toHaveBeenCalledWith(["auth", "token"]);
  });

  it("returns null when gh is missing or logged out", () => {
    expect(
      resolveToken({}, () => {
        throw new Error("gh not found");
      }),
    ).toBeNull();
    expect(resolveToken({}, () => "")).toBeNull();
  });
});

describe("run", () => {
  const quiet = () => {};

  it("posts the status for the reviewed PR head", async () => {
    const fetchImpl = fakeGitHub();
    const result = await run(
      ["--pr", "7", "--sha", HEAD, "--state", "success", "--reviewer", "Sonnet 5.5"],
      { env: { GH_TOKEN: "t" }, fetchImpl, log: quiet },
    );
    expect(result).toMatchObject({ posted: true, sha: HEAD });
    // PR-uppslag, tre listor (Grokbottens fynd) och statusskrivning.
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    const [url, init] = fetchImpl.mock.calls[4]!;
    expect(String(url)).toBe(
      `https://api.github.com/repos/Jakeminator123/sajtmaskin/statuses/${HEAD}`,
    );
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer t");
    expect(JSON.parse(String(init?.body))).toEqual({
      state: "success",
      context: "buggranskning",
      description: "Sonnet 5.5: inga blockerande fynd",
    });
  });

  it("refuses a reviewed SHA that is no longer the PR head", async () => {
    const fetchImpl = fakeGitHub({ pull: openPull(OTHER) });
    await expect(
      run(["--pr", "7", "--sha", HEAD, "--state", "success", "--reviewer", "Opus"], {
        env: { GH_TOKEN: "t" },
        fetchImpl,
        log: quiet,
      }),
    ).rejects.toThrow(/ny push kräver ny granskning/u);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refuses success on a PR younger than three minutes and writes nothing", async () => {
    const fetchImpl = fakeGitHub();
    await expect(
      run(SUCCESS_ARGS, {
        env: { GH_TOKEN: "t" },
        fetchImpl,
        log: quiet,
        now: afterCreation(MIN_PR_AGE_MS - 1_000),
      }),
    ).rejects.toThrow(/skapades för 179 s sedan\. Vänta 1 s till/u);
    // Bara PR-uppslaget: varken kommentarslista eller statusskrivning.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("allows success exactly three minutes after the PR was created", async () => {
    const fetchImpl = fakeGitHub();
    const result = await run(SUCCESS_ARGS, {
      env: { GH_TOKEN: "t" },
      fetchImpl,
      log: quiet,
      now: afterCreation(MIN_PR_AGE_MS),
    });
    expect(result).toMatchObject({ posted: true, sha: HEAD });
  });

  it("refuses success when GitHub gives no creation time", async () => {
    const fetchImpl = fakeGitHub({ pull: openPull(HEAD, "open", "") });
    await expect(
      run(SUCCESS_ARGS, { env: { GH_TOKEN: "t" }, fetchImpl, log: quiet }),
    ).rejects.toThrow(/ingen skapandetid/u);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("lets failure and pending through on a brand new PR", async () => {
    for (const argv of [
      ["--pr", "7", "--state", "pending"],
      ["--pr", "7", "--state", "failure", "--reviewer", "Opus", "--summary", "P1 a.ts:3"],
    ]) {
      const fetchImpl = fakeGitHub();
      const result = await run(argv, {
        env: { GH_TOKEN: "t" },
        fetchImpl,
        log: quiet,
        now: afterCreation(1_000),
      });
      expect(result).toMatchObject({ posted: true });
      // Ingen kommentarslista behövs när statusen inte blir grön.
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
  });

  it("refuses a too young PR in dry-run as well", async () => {
    const fetchImpl = fakeGitHub();
    await expect(
      run([...SUCCESS_ARGS, "--dry-run"], {
        env: { GH_TOKEN: "t" },
        fetchImpl,
        log: quiet,
        now: afterCreation(0),
      }),
    ).rejects.toThrow(/Vänta 180 s till/u);
  });

  const finding = (id: string): Post => ({
    body: "[SAJTMASKIN] Bugg 80 % × impact 4: src/a.ts:12",
    html_url: `https://github.com/x/y/pull/7#${id}`,
  });
  const noise = (id: string): Post => ({
    body: "Vanlig kommentar",
    html_url: `https://github.com/x/y/pull/7#${id}`,
  });

  async function runSuccess(fetchImpl: ReturnType<typeof fakeGitHub>) {
    const lines: string[] = [];
    const result = await run(SUCCESS_ARGS, {
      env: { GH_TOKEN: "t" },
      fetchImpl,
      log: (line) => lines.push(line),
    });
    return { result, output: lines.join("\n") };
  }

  it("lists the Grok bot's finding in an ordinary PR comment and still posts", async () => {
    const fetchImpl = fakeGitHub({ comments: [noise("issuecomment-1"), finding("issuecomment-2")] });
    const { result, output } = await runSuccess(fetchImpl);
    expect(result).toMatchObject({ posted: true });
    expect(output).toContain(`1 ${GROKBOT_COMMENT_MARKER}-inlägg från Grokbotten`);
    expect(output).toContain("issuecomment-2");
    expect(output).not.toContain("issuecomment-1");
  });

  it.each([
    ["a review body", { reviews: [finding("pullrequestreview-3")] }, "pullrequestreview-3"],
    ["a line comment", { lineComments: [finding("discussion_r4")] }, "discussion_r4"],
  ])("finds the Grok bot's finding in %s", async (_where, lists, anchor) => {
    const { output } = await runSuccess(fakeGitHub(lists));
    expect(output).toContain(`1 ${GROKBOT_COMMENT_MARKER}-inlägg från Grokbotten`);
    expect(output).toContain(anchor);
    expect(output).not.toContain("inget klartecken");
  });

  it("reads past the first hundred comments", async () => {
    const comments = Array.from({ length: 130 }, (_, index) => noise(`issuecomment-${index}`));
    comments[125] = finding("issuecomment-sent");
    const fetchImpl = fakeGitHub({ comments });
    const { output } = await runSuccess(fetchImpl);
    expect(output).toContain("issuecomment-sent");
    const commentPages = fetchImpl.mock.calls
      .map(([url]) => String(url))
      .filter((href) => href.includes("/issues/7/comments"));
    expect(commentPages).toEqual([
      expect.stringContaining("per_page=100&page=1"),
      expect.stringContaining("per_page=100&page=2"),
    ]);
  });

  it("does not present an empty list as a green light", async () => {
    const { output } = await runSuccess(fakeGitHub());
    expect(output).toContain(`Inga ${GROKBOT_COMMENT_MARKER}-inlägg hittade på PR:n än`);
    expect(output).toContain("inget klartecken");
    expect(output).toContain("grok-buggranskning\\PR-7.txt");
  });

  it("tells the reviewer to read by hand when the lists cannot be read", async () => {
    const { result, output } = await runSuccess(fakeGitHub({ listCode: 500 }));
    expect(result).toMatchObject({ posted: true });
    expect(output).toContain("Kunde inte läsa PR:ens kommentarer och reviews");
    expect(output).toContain("grok-buggranskning\\PR-7.txt");
    expect(output).not.toContain("Inga [SAJTMASKIN]-inlägg");
  });

  it("refuses closed PRs", async () => {
    const fetchImpl = fakeGitHub({ pull: openPull(HEAD, "closed") });
    await expect(
      run(["--pr", "7", "--state", "pending"], { env: { GH_TOKEN: "t" }, fetchImpl, log: quiet }),
    ).rejects.toThrow(/inte öppen/u);
  });

  it("uses the current head for failure and pending with only --pr", async () => {
    const fetchImpl = fakeGitHub({ pull: openPull(OTHER) });
    const result = await run(
      ["--pr", "7", "--state", "failure", "--reviewer", "Opus", "--summary", "P1 a.ts:3"],
      { env: { GH_TOKEN: "t" }, fetchImpl, log: quiet },
    );
    expect(result).toMatchObject({ posted: true, sha: OTHER });
    expect(String(fetchImpl.mock.calls[1]![0])).toContain(`/statuses/${OTHER}`);
  });

  it("dry-run with --sha needs neither token nor network", async () => {
    const fetchImpl = vi.fn();
    const runGh = vi.fn(() => "");
    const lines: string[] = [];
    const result = await run(
      ["--sha", HEAD, "--state", "failure", "--reviewer", "Opus", "--summary", "x", "--dry-run"],
      { env: {}, fetchImpl, runGh, log: (line) => lines.push(line) },
    );
    expect(result).toMatchObject({ posted: false, sha: HEAD });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runGh).not.toHaveBeenCalled();
    expect(lines.join("\n")).toContain(`[dry-run] POST https://api.github.com/repos/`);
  });

  it("suggests --pr when success is bound to a bare SHA", async () => {
    const lines: string[] = [];
    await run(["--sha", HEAD, "--state", "success", "--reviewer", "Opus", "--dry-run"], {
      env: {},
      fetchImpl: vi.fn(),
      log: (line) => lines.push(line),
    });
    expect(lines.join("\n")).toContain("Tips: lägg till --pr");
  });

  it("dry-run with --pr only reads the PR and never posts", async () => {
    const fetchImpl = fakeGitHub();
    await run(["--pr", "7", "--state", "pending", "--dry-run"], {
      env: {},
      fetchImpl,
      runGh: () => "",
      log: quiet,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![1]?.method).toBe("GET");
  });

  it("fails clearly without a token", async () => {
    await expect(
      run(["--sha", HEAD, "--state", "pending"], {
        env: {},
        fetchImpl: vi.fn(),
        runGh: () => {
          throw new Error("gh not found");
        },
        log: quiet,
      }),
    ).rejects.toThrow(/ingen GitHub-token/u);
  });

  it("reports GitHub errors with status and a hint", async () => {
    const fetchImpl = fakeGitHub({
      statusCode: 403,
      statusBody: { message: "Resource not accessible by personal access token" },
    });
    await expect(
      run(["--sha", HEAD, "--state", "pending"], { env: { GH_TOKEN: "t" }, fetchImpl, log: quiet }),
    ).rejects.toThrow(/403.*Resource not accessible.*skrivrätt/u);
  });

  it("honours GITHUB_API_URL without a trailing slash", async () => {
    const fetchImpl = fakeGitHub();
    await run(["--sha", HEAD, "--state", "pending"], {
      env: { GH_TOKEN: "t", GITHUB_API_URL: "https://ghe.example/api/v3/" },
      fetchImpl,
      log: quiet,
    });
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(
      `https://ghe.example/api/v3/repos/Jakeminator123/sajtmaskin/statuses/${HEAD}`,
    );
  });

  it("prints usage for --help", async () => {
    const lines: string[] = [];
    await expect(run(["--help"], { env: {}, log: (line) => lines.push(line) })).resolves.toEqual({
      posted: false,
      help: true,
    });
    expect(lines.join("\n")).toContain("npm run review:status");
  });
});
