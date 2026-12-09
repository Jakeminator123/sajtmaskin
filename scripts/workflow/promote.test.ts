import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { parseGitNameStatus } from "./path-impact.mjs";
import {
  FLY_HOST_HEALTH_URL,
  PRODUCTION_BRANCH,
  STAGING_BRANCH,
  buildPromoteBody,
  buildPromoteBranchName,
  buildPromoteRemainingSteps,
  buildPromoteTitle,
  commitRangeStart,
  evaluatePromotePlan,
  findOwnerReviewPaths,
  hasContentToPromote,
  ownerReviewPrefixesFromPolicy,
  missingProductionSyncMessage,
  parseCommitLines,
  parsePromoteArgs,
  parseRemoteBranchNames,
  selectPromoteHighlights,
} from "./promote.mjs";
import { assertFreshVerificationBase, resolveVerificationBase } from "./verify-pr.mjs";

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeCommit(cwd: string, file: string, contents: string, message: string) {
  writeFileSync(join(cwd, file), contents);
  git(cwd, ["add", file]);
  git(cwd, ["commit", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

/**
 * Kör en utskriven git-rad som en agent gör, med `<sourceSha>` ersatt.
 * `$(git …)` löses först, så raden körs utan skal. Returnerar exitkoden.
 */
function runPrintedGitCommand(cwd: string, line: string, sourceSha: string) {
  const command = line
    .replaceAll("<sourceSha>", sourceSha)
    .replace(/\$\((git [^)]*)\)/g, (_match, inner: string) => git(cwd, inner.split(/\s+/).slice(1)));
  return spawnSync("git", command.split(/\s+/).slice(1), { cwd, stdio: "ignore" }).status;
}

function planFromRefs(cwd: string, productionRef: string, stagingRef: string) {
  const rangeStart = commitRangeStart(null, productionRef);
  const commits = parseCommitLines(
    git(cwd, ["log", "--oneline", "--no-decorate", `${rangeStart}..${stagingRef}`]),
  );
  return evaluatePromotePlan({
    productionSha: git(cwd, ["rev-parse", productionRef]),
    stagingSha: git(cwd, ["rev-parse", stagingRef]),
    productionTree: git(cwd, ["rev-parse", `${productionRef}^{tree}`]),
    stagingTree: git(cwd, ["rev-parse", `${stagingRef}^{tree}`]),
    commits,
  });
}

/** Isolerat repo med master + preview, utan remote. */
function seedPromoteRepo() {
  const cwd = mkdtempSync(join(tmpdir(), "promote-plan-"));
  git(cwd, ["init", "-b", "master"]);
  git(cwd, ["config", "user.name", "Promote Test"]);
  git(cwd, ["config", "user.email", "promote-test@example.com"]);
  // Fixtures must not launch background Git maintenance during teardown.
  git(cwd, ["config", "gc.auto", "0"]);
  git(cwd, ["config", "maintenance.auto", "false"]);
  writeCommit(cwd, "base.txt", "base\n", "base");
  git(cwd, ["branch", "preview"]);
  return cwd;
}

function removePromoteRepo(cwd: string) {
  const target = resolve(cwd);
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("promote-plan-")) {
    throw new Error(`Refusing cleanup outside a promote-plan fixture: ${target}`);
  }
  // Retry transient filesystem races without suppressing persistent failures.
  rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

describe("promote fixture cleanup", () => {
  it("refuses the temp root and unrelated directories", () => {
    expect(() => removePromoteRepo(tmpdir())).toThrow("Refusing cleanup");
    expect(() => removePromoteRepo(join(tmpdir(), "unrelated-repo"))).toThrow("Refusing cleanup");
    expect(() => removePromoteRepo(join(process.cwd(), "promote-plan-unrelated"))).toThrow("Refusing cleanup");
  });
});

describe("promote-flödets riktning", () => {
  it("promoterar från staging till produktion, aldrig tvärtom", () => {
    expect(STAGING_BRANCH).toBe("preview");
    expect(PRODUCTION_BRANCH).toBe("master");
  });
});

describe("parsePromoteArgs", () => {
  it("defaultar till en riktig körning utan datumöverstyrning", () => {
    expect(parsePromoteArgs([])).toEqual({ dryRun: false, date: null, draft: false });
  });

  it("läser flaggorna", () => {
    expect(parsePromoteArgs(["--dry-run", "--draft", "--date", "2026-09-08"])).toEqual({
      dryRun: true,
      draft: true,
      date: "2026-09-08",
    });
  });

  it("kastar på okänt argument i stället för att tyst ignorera det", () => {
    expect(() => parsePromoteArgs(["--merge"])).toThrow(/okänt argument/);
  });
});

describe("buildPromoteBranchName", () => {
  // Kärnan i fixen efter 2026-09-08: promote-PR:en får ALDRIG ha `preview` som
  // head-gren, eftersom repots delete_branch_on_merge då raderar staging.
  it("skapar en slaskgren och aldrig staging-grenen själv", () => {
    const branch = buildPromoteBranchName("2026-09-08");
    expect(branch).toBe("promote/2026-09-08");
    expect(branch).not.toBe(STAGING_BRANCH);
  });

  it("undviker kollision när dagens gren redan finns kvar", () => {
    expect(buildPromoteBranchName("2026-09-08", ["promote/2026-09-08"])).toBe(
      "promote/2026-09-08-2",
    );
    expect(
      buildPromoteBranchName("2026-09-08", ["promote/2026-09-08", "promote/2026-09-08-2"]),
    ).toBe("promote/2026-09-08-3");
  });
});

describe("parseRemoteBranchNames", () => {
  // Bugbot på #1301: kollisionskontrollen läste tidigare lokala
  // refs/remotes/origin/promote/*, som aldrig hämtas — en promote-gren från en
  // tidigare körning var osynlig och refs-API:t svarade "Reference already
  // exists". Listan måste komma från remoten.
  it("plockar grennamnen ur git ls-remote --heads", () => {
    const stdout = [
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2\trefs/heads/promote/2026-09-08",
      "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3\trefs/heads/promote/2026-09-08-2",
    ].join("\n");
    expect(parseRemoteBranchNames(stdout)).toEqual(["promote/2026-09-08", "promote/2026-09-08-2"]);
  });

  it("ger tom lista när remoten inte har någon promote-gren", () => {
    expect(parseRemoteBranchNames("")).toEqual([]);
    expect(parseRemoteBranchNames(null)).toEqual([]);
  });

  it("hänger ihop med namngivningen: en befintlig fjärrgren ger nytt namn", () => {
    const existing = parseRemoteBranchNames(
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2\trefs/heads/promote/2026-09-08",
    );
    expect(buildPromoteBranchName("2026-09-08", existing)).toBe("promote/2026-09-08-2");
  });
});

describe("ownerReviewPrefixesFromPolicy", () => {
  // Förvarningen måste läsa produktionspolicyn från master, inte checkoutens
  // ännu osläppta policy. Trasig lista ska kasta, inte tyst bli tom.
  it("läser prefixlistan ur policy-JSON", () => {
    expect(
      ownerReviewPrefixesFromPolicy(
        JSON.stringify({ ownerReviewPathPrefixes: [".github/workflows/", "scripts/ci/"] }),
      ),
    ).toEqual([".github/workflows/", "scripts/ci/"]);
  });

  it("faller tillbaka på controllerns default när nyckeln saknas", () => {
    expect(ownerReviewPrefixesFromPolicy(JSON.stringify({ trunk: "master" }))).toEqual([
      ".github/workflows/",
    ]);
  });

  it("läser föregående policynyckel från en ännu opromotad master", () => {
    expect(
      ownerReviewPrefixesFromPolicy(
        JSON.stringify({ manualMergePathPrefixes: ["scripts/ci/", "scripts/workflow/"] }),
      ),
    ).toEqual(["scripts/ci/", "scripts/workflow/"]);
  });

  it("kastar på trasig lista i stället för att tyst tömma varningen", () => {
    expect(() =>
      ownerReviewPrefixesFromPolicy(JSON.stringify({ ownerReviewPathPrefixes: "scripts/ci/" })),
    ).toThrow(/stränglista/);
    expect(() => ownerReviewPrefixesFromPolicy("")).toThrow();
  });

  it("hänger ihop med den fail-closed name-status-parsern från verify:pr", () => {
    // Rename ger båda namnen; controllern läser previous_filename.
    const paths = parseGitNameStatus(
      ["M\0src/app.ts", "R100\0scripts/ci/old.mjs\0scripts/other/new.mjs", ""].join("\0"),
    );
    expect(findOwnerReviewPaths(paths, [".github/workflows/", "scripts/ci/"])).toEqual([
      "scripts/ci/old.mjs",
    ]);
  });
});

describe("findOwnerReviewPaths", () => {
  it("hittar sökvägar som börjar med ett prefix", () => {
    expect(
      findOwnerReviewPaths(["src/app.ts", ".github/workflows/ci.yml"], [".github/workflows/"]),
    ).toEqual([".github/workflows/ci.yml"]);
  });

  it("ger tom lista utan träff", () => {
    expect(findOwnerReviewPaths(["src/app.ts"], [".github/workflows/"])).toEqual([]);
  });

  it("deduplicerar och sorterar", () => {
    expect(
      findOwnerReviewPaths(
        ["config/agent-workflow.json", ".github/workflows/ci.yml", "config/agent-workflow.json"],
        ["config/agent-workflow.json", ".github/workflows/"],
      ),
    ).toEqual([".github/workflows/ci.yml", "config/agent-workflow.json"]);
  });

  it("matchar exakt fil-prefix och katalogprefix", () => {
    expect(
      findOwnerReviewPaths(
        ["config/agent-workflow.json", "config/other.json"],
        ["config/agent-workflow.json"],
      ),
    ).toEqual(["config/agent-workflow.json"]);
    expect(
      findOwnerReviewPaths(
        [".github/workflows/ci.yml", ".github/CODEOWNERS"],
        [".github/workflows/"],
      ),
    ).toEqual([".github/workflows/ci.yml"]);
  });

  it("klassar den riktiga policyns agent-workflow.json som träff", () => {
    const prefixes = ownerReviewPrefixesFromPolicy(
      readFileSync(resolve(process.cwd(), "config/agent-workflow.json"), "utf8"),
    );
    expect(findOwnerReviewPaths(["config/agent-workflow.json", "README.md"], prefixes)).toEqual([
      "config/agent-workflow.json",
    ]);
  });
});

describe("parseCommitLines", () => {
  it("plockar sha och rubrik ur git log --oneline", () => {
    expect(
      parseCommitLines("6c1022e5a Builder-feedback\nc27f22d18 docs(decisions): preview"),
    ).toEqual([
      { sha: "6c1022e5a", subject: "Builder-feedback" },
      { sha: "c27f22d18", subject: "docs(decisions): preview" },
    ]);
  });

  it("tål tom och skräpig input utan att kasta", () => {
    expect(parseCommitLines("")).toEqual([]);
    expect(parseCommitLines(null)).toEqual([]);
    expect(parseCommitLines("inte en commitrad")).toEqual([]);
  });
});

describe("selectPromoteHighlights", () => {
  it("filtrerar bort merge-commits — de beskriver hur, inte vad", () => {
    const commits = parseCommitLines(
      [
        "aaaaaaa Merge branch 'origin/preview' into fix/x",
        "bbbbbbb fix(ci): kör CI även för PR:ar mot preview",
        "ccccccc Merge pull request #1 from x",
      ].join("\n"),
    );
    expect(selectPromoteHighlights(commits).map((c: { sha: string }) => c.sha)).toEqual([
      "bbbbbbb",
    ]);
  });
});

describe("commitRangeStart", () => {
  it("börjar alltid vid production — synk-mergen är ingen säker cutoff", () => {
    expect(commitRangeStart("abc123", "origin/master")).toBe("origin/master");
    expect(commitRangeStart(null, "origin/master")).toBe("origin/master");
    expect(commitRangeStart("", "refs/heads/master")).toBe("refs/heads/master");
  });
});

describe("hasContentToPromote", () => {
  const onlySync = parseCommitLines("aaaaaaa Merge branch 'master' into preview");
  const real = parseCommitLines("aaaaaaa sync: master → preview\nbbbbbbb fix: riktig ändring");

  it("släpper inte när träden är identiska, oavsett commits", () => {
    expect(hasContentToPromote(onlySync, false)).toBe(false);
    expect(hasContentToPromote(real, false)).toBe(false);
  });

  it("släpper när trädet skiljer sig även om commitlistan efter synk är tom", () => {
    expect(hasContentToPromote([], true)).toBe(true);
    expect(hasContentToPromote(onlySync, true)).toBe(true);
    expect(hasContentToPromote(real, true)).toBe(true);
  });
});

describe("missingProductionSyncMessage", () => {
  it("pekar på egen merge-commit-PR och förbjuder serverside synk", () => {
    const message = missingProductionSyncMessage({
      productionBranch: "master",
      stagingBranch: "preview",
      baseSha: "abcdef12deadbeef",
    });
    expect(message).toContain("saknar origin/master (abcdef12)");
    expect(message).toMatch(/MERGE-commit/i);
    expect(message).toMatch(/inte squash/i);
    expect(message).toMatch(/synkar inte/i);
      expect(message).toContain("synkbranch från färsk origin/preview");
  });
});

describe("verify:pr bas och ancestry i ett tillfälligt git-repo", () => {
  it("stoppar rå master men godkänner en preview-baserad synk som innehåller båda tips", () => {
    const cwd = seedPromoteRepo();
    try {
      git(cwd, ["checkout", "preview"]);
      writeCommit(cwd, "preview-only.txt", "staging\n", "feat: preview-only");
      git(cwd, ["update-ref", "refs/remotes/origin/preview", "preview"]);
      git(cwd, ["checkout", "master"]);
      writeCommit(cwd, "hotfix.txt", "production\n", "fix: production-only");
      const gitCommand = (args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });
      const policy = { trunk: "master" };
      const branch = git(cwd, ["branch", "--show-current"]);
      const base = resolveVerificationBase({ explicitBase: null, branch, policy });
      expect(base).toBe("origin/preview");
      expect(() => assertFreshVerificationBase({ branch, base }, gitCommand)).toThrow(
        "master innehåller inte färsk origin/preview",
      );

      git(cwd, ["checkout", "-b", "sync-from-preview", "origin/preview"]);
      git(cwd, ["merge", "master", "-m", "sync: master into preview"]);
      expect(() =>
        assertFreshVerificationBase({ branch: "sync-from-preview", base }, gitCommand),
      ).not.toThrow();
      expect(git(cwd, ["merge-base", "--is-ancestor", "master", "HEAD"])).toBe("");
      expect(parseGitNameStatus(git(cwd, ["diff", "--name-status", "-z", base]))).toEqual([
        "hotfix.txt",
      ]);
    } finally {
      removePromoteRepo(cwd);
    }
  });
});

describe("evaluatePromotePlan i tillfälliga git-repon", () => {
  it("hittar osläppt C efter selektiv release av B + synk-merge", () => {
    const cwd = seedPromoteRepo();
    try {
      git(cwd, ["checkout", "preview"]);
      const bSha = writeCommit(cwd, "b.txt", "B\n", "feat: B");
      writeCommit(cwd, "c.txt", "C\n", "feat: C");

      // Selektiv release: bara B landar på master (cherry-pick), inte hela tippen.
      git(cwd, ["checkout", "master"]);
      git(cwd, ["cherry-pick", bSha]);

      git(cwd, ["checkout", "preview"]);
      git(cwd, ["merge", "master", "-m", "sync: master → preview"]);

      // Buggen: range från synk-mergen ger 0 commits → gammalt hasContent sa nej.
      const syncMerge = git(cwd, ["rev-parse", "HEAD"]);
      const postSyncCommits = parseCommitLines(
        git(cwd, ["log", "--oneline", "--no-decorate", `${syncMerge}..preview`]),
      );
      expect(postSyncCommits).toEqual([]);

      const plan = planFromRefs(cwd, "master", "preview");
      expect(plan.treeDiffers).toBe(true);
      expect(plan.shouldPromote).toBe(true);
      expect(plan.commits.some((c) => c.subject.includes("feat: C"))).toBe(true);
      const changedPaths = parseGitNameStatus(
        git(cwd, ["diff", "--name-status", "-z", "-M", "master", "preview"]),
      );
      const body = buildPromoteBody({
        changedPaths,
        baseSha: git(cwd, ["rev-parse", "master"]),
        headSha: git(cwd, ["rev-parse", "preview"]),
        branch: "promote/test",
        date: "2026-09-08",
      });
      expect(body).toContain("`c.txt`");
      expect(body).not.toContain("`b.txt`");
    } finally {
      removePromoteRepo(cwd);
    }
  });

  it("säger inget att promota efter squash-release med identiska träd + synk", () => {
    const cwd = seedPromoteRepo();
    try {
      git(cwd, ["checkout", "preview"]);
      writeCommit(cwd, "feat.txt", "feature\n", "feat: landar på preview");

      // Squash-liknande: master får samma träd i en ny commit utan previews SHA.
      const tree = git(cwd, ["rev-parse", "preview^{tree}"]);
      git(cwd, ["checkout", "master"]);
      const squashSha = git(cwd, ["commit-tree", tree, "-p", "HEAD", "-m", "promote: squash"]);
      git(cwd, ["reset", "--hard", squashSha]);

      git(cwd, ["checkout", "preview"]);
      git(cwd, ["merge", "master", "-m", "sync: master → preview"]);

      const plan = planFromRefs(cwd, "master", "preview");
      expect(plan.treeDiffers).toBe(false);
      expect(plan.shouldPromote).toBe(false);

      writeCommit(cwd, "new.txt", "new work\n", "feat: new work after squash");
      const changedPaths = parseGitNameStatus(
        git(cwd, ["diff", "--name-status", "-z", "-M", "master", "preview"]),
      );
      expect(changedPaths).toEqual(["new.txt"]);
      const body = buildPromoteBody({
        changedPaths,
        baseSha: git(cwd, ["rev-parse", "master"]),
        headSha: git(cwd, ["rev-parse", "preview"]),
        branch: "promote/test",
        date: "2026-09-08",
      });
      expect(body).toContain("`new.txt`");
      expect(body).not.toContain("`feat.txt`");
    } finally {
      removePromoteRepo(cwd);
    }
  });

  it("hittar fortfarande osläppt preview-arbete efter hotfix på master + synk", () => {
    const cwd = seedPromoteRepo();
    try {
      git(cwd, ["checkout", "preview"]);
      writeCommit(cwd, "preview-only.txt", "staging\n", "feat: preview-only");

      git(cwd, ["checkout", "master"]);
      writeCommit(cwd, "hotfix.txt", "prod fix\n", "fix: hotfix on master");

      git(cwd, ["checkout", "preview"]);
      git(cwd, ["merge", "master", "-m", "sync: master → preview"]);

      const plan = planFromRefs(cwd, "master", "preview");
      expect(plan.treeDiffers).toBe(true);
      expect(plan.shouldPromote).toBe(true);
      expect(plan.commits.some((c) => c.subject.includes("preview-only"))).toBe(true);
    } finally {
      removePromoteRepo(cwd);
    }
  });

  it("säger inget att promota när tipparna är samma", () => {
    const cwd = seedPromoteRepo();
    try {
      const plan = planFromRefs(cwd, "master", "preview");
      expect(plan.sameTip).toBe(true);
      expect(plan.shouldPromote).toBe(false);
    } finally {
      removePromoteRepo(cwd);
    }
  });

  it("säger inget att promota när träden är identiska trots divergens", () => {
    const cwd = seedPromoteRepo();
    try {
      git(cwd, ["checkout", "preview"]);
      writeCommit(cwd, "same.txt", "x\n", "preview touch");
      git(cwd, ["checkout", "master"]);
      writeCommit(cwd, "same.txt", "x\n", "master touch");

      const plan = planFromRefs(cwd, "master", "preview");
      expect(plan.sameTip).toBe(false);
      expect(plan.treeDiffers).toBe(false);
      expect(plan.shouldPromote).toBe(false);
    } finally {
      removePromoteRepo(cwd);
    }
  });

  it("räknar nya preview-commits som tillkommer under releaseförberedelsen", () => {
    const cwd = seedPromoteRepo();
    try {
      git(cwd, ["checkout", "preview"]);
      writeCommit(cwd, "a.txt", "A\n", "feat: A");
      const mid = planFromRefs(cwd, "master", "preview");
      expect(mid.shouldPromote).toBe(true);

      writeCommit(cwd, "extra.txt", "extra\n", "feat: under förberedelse");
      const later = planFromRefs(cwd, "master", "preview");
      expect(later.shouldPromote).toBe(true);
      expect(later.commits.some((c) => c.subject.includes("under förberedelse"))).toBe(true);
      expect(later.commits.length).toBeGreaterThan(mid.commits.length);
    } finally {
      removePromoteRepo(cwd);
    }
  });
});

describe("buildPromoteTitle", () => {
  it("beskriver faktisk träddiff i stället för squashad commithistorik", () => {
    expect(buildPromoteTitle(["src/new.ts"], "2026-09-08")).toBe(
      "promote: 1 ändrad sökväg från preview till master (2026-09-08)",
    );
  });

  it("räknar ändringarna när de är flera", () => {
    expect(buildPromoteTitle(["a.txt", "b.txt", "c.txt"], "2026-09-08")).toBe(
      "promote: 3 ändrade sökvägar från preview till master (2026-09-08)",
    );
  });
});

describe("buildPromoteRemainingSteps", () => {
  it("H16: kräver att Fly-hostens release.sourceSha följer H06-regeln före merge", () => {
    const steps = buildPromoteRemainingSteps().join("\n");
    expect(steps).toContain(FLY_HOST_HEALTH_URL);
    expect(steps).toContain("release.sourceSha");
    expect(steps).toContain("förfader till origin/preview eller origin/master");
    expect(steps).toContain("git merge-base --is-ancestor <sourceSha> origin/preview");
    expect(steps).toContain("git diff --quiet <sourceSha> origin/preview -- preview-host/");
    expect(steps).toContain("npm --prefix preview-host run deploy -- --plan");
    expect(steps).toContain("ägarbeslut 2026-12-08");
    expect(steps).toContain("Andra Fly-, Vercel-, Render- eller env-ändringar kräver fortfarande ägarens ja");
  });

  it("H18: Fly-punktens git-kommandon godtar en deploy från master-squashen och larmar när preview har en nyare hoständring", () => {
    const cwd = seedPromoteRepo();
    try {
      mkdirSync(join(cwd, "preview-host"));
      git(cwd, ["checkout", "-q", "preview"]);
      writeCommit(cwd, "preview-host/server.js", "v2\n", "host change on preview");
      // Squash-release till master och synk tillbaka med merge-commit, som i flödet.
      git(cwd, ["checkout", "-q", "master"]);
      git(cwd, ["merge", "--squash", "preview"]);
      git(cwd, ["commit", "-m", "promote (squash)"]);
      const squash = git(cwd, ["rev-parse", "HEAD"]);
      git(cwd, ["checkout", "-q", "preview"]);
      git(cwd, ["merge", "--no-ff", "-m", "sync master", "master"]);
      git(cwd, ["update-ref", "refs/remotes/origin/master", "master"]);
      git(cwd, ["update-ref", "refs/remotes/origin/preview", "preview"]);

      const commands = buildPromoteRemainingSteps()
        .map((line) => line.trim())
        .filter((line) => line.startsWith("git "));
      expect(commands).toHaveLength(2);
      for (const command of commands) {
        expect(runPrintedGitCommand(cwd, command, squash), command).toBe(0);
      }

      writeCommit(cwd, "preview-host/server.js", "v3\n", "newer host change on preview");
      git(cwd, ["update-ref", "refs/remotes/origin/preview", "preview"]);
      expect(commands.map((command) => runPrintedGitCommand(cwd, command, squash))).toContain(1);
    } finally {
      removePromoteRepo(cwd);
    }
  });

  it("H16: Fly-punkten ligger före ägarbekräftelsen och numreringen hänger ihop", () => {
    const numbered = buildPromoteRemainingSteps({ ownerReviewPaths: ["config/agent-workflow.json"] })
      .filter((line) => /^ {3}\d+\. /.test(line));
    expect(numbered.map((line) => line.trim().split(".")[0])).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(numbered[2]).toContain("Fly-hosten");
    expect(numbered[3]).toContain("ägarbekräftelse");
    expect(numbered[5]).toContain("ownerbeslut");
    expect(buildPromoteRemainingSteps().filter((line) => /^ {3}\d+\. /.test(line))).toHaveLength(5);
  });
});

describe("buildPromoteBody", () => {
  const changedPaths = ["c.txt", "src/new.ts"];
  const body = buildPromoteBody({
    changedPaths,
    baseSha: "95b8f29bbcd36a8c66b9d3aed751d5cb48c1d55a",
    headSha: "6c1022e5a5262d6f0967aa87cd0b82a062d6b80e",
    branch: "promote/2026-09-08",
    date: "2026-09-08",
  });

  it("listar endast faktiskt ändrade sökvägar", () => {
    expect(body).toContain("`c.txt`");
    expect(body).toContain("`src/new.ts`");
    expect(body).not.toContain("aaaaaaa1");
    expect(body).toContain("Faktisk diff mot produktion");
  });

  it("bär båda SHA:na som mergegrinden behöver", () => {
    expect(body).toContain("95b8f29bbcd36a8c66b9d3aed751d5cb48c1d55a");
    expect(body).toContain("6c1022e5a5262d6f0967aa87cd0b82a062d6b80e");
  });

  it("varnar för produktion och pekar på mergegrinden", () => {
    expect(body).toContain("sajtmaskin.se");
    expect(body).toContain(".cursor/rules/pr-merge.mdc");
  });

  it("förklarar varför head är en slaskgren och inte preview", () => {
    expect(body).toContain("promote/2026-09-08");
    expect(body).toContain("auto-delete");
  });

  it("lämnar verifieringsrutorna OCH bocken för produktion omarkerade", () => {
    // Promote-PR:en får aldrig födas med ifyllda bockar — checkarna körs på
    // promote-headen, inte på del-PR:arna mot preview.
    expect(body).not.toContain("- [x]");
    expect(body).toContain("- [ ] P0/P1 = 0");
    expect(body).toContain("- [ ] Full dossiermatris grön på promote-headen");
    expect(body).toContain("samtliga aktuella paket med filer");
  });

  it("begränsar fillistan utan att tappa totala diffstorleken", () => {
    const manyPaths = Array.from({ length: 101 }, (_, i) => `src/change-${i}.ts`);
    const largeBody = buildPromoteBody({
      changedPaths: manyPaths,
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      branch: "promote/test",
      date: "2026-09-08",
    });
    expect(largeBody).toContain("101 ändrade sökvägar");
    expect(largeBody).toContain("`src/change-99.ts`");
    expect(largeBody).not.toContain("`src/change-100.ts`");
    expect(largeBody).toContain("1 ytterligare sökvägar");
    expect(largeBody.length).toBeLessThan(65_536);
  });

  it("utelämnar ownersektionen när inga känsliga ytor träffas", () => {
    expect(body).not.toContain("## Ownerbeslut krävs");
    expect(body).toContain("Manuell merge kräver uttrycklig ägarbekräftelse");
    expect(body).toContain("Master-promotes auto-mergas aldrig");
  });

  it("lägger till omarkerad ownersektion när känsliga ytor träffas", () => {
    const withHits = buildPromoteBody({
      changedPaths,
      baseSha: "95b8f29bbcd36a8c66b9d3aed751d5cb48c1d55a",
      headSha: "6c1022e5a5262d6f0967aa87cd0b82a062d6b80e",
      branch: "promote/2026-09-08",
      date: "2026-09-08",
      ownerReviewPaths: ["config/agent-workflow.json"],
    });
    expect(withHits).toContain("## Ownerbeslut krävs");
    expect(withHits).toContain("`config/agent-workflow.json`");
    expect(withHits).toContain(
      "- [ ] Nödvändigt ownerbeslut är registrerat i PR:n",
    );
    expect(withHits).not.toContain("- [x]");
  });
});
