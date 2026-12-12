import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { MASTER_ONLY_REQUIRED_CHECK_OWNERS, REQUIRED_CHECK_OWNERS, requiredCheckOwnerSpec } from "./required-check-owners.mjs";

import {
  collectEsmSpecifiers,
  evaluateCiBranch,
  evaluateCiScopeWorkflow,
  evaluateDependencyFreeImportGraph,
  evaluateDossierAcceptanceWorkflow,
  evaluateHotfixDeliveryContract,
  evaluatePolicyFloors,
  evaluateCheckWriteGrants,
  evaluatePrBaseGuardWorkflow,
  evaluatePrHeadWorkflowPermissions,
  evaluatePullRequestTargetWorkflows,
  evaluateReservedWorkflowCheckNames,
  evaluateRetiredBugIdFloor,
  evaluateSecretWorkflowDispatches,
  evaluateTrustedControllerImportGraph,
  evaluateTrustedControllerPermissions,
  evaluateWorkflowCheckouts,
  evaluateWorkflowContract,
} from "./check-contract.mjs";
import {
  PATH_GROUP_FLOORS,
  collectImpact,
  expandBraces,
  loadWorkflowInputs,
  normalizeRepoPath,
  parseGitNameStatus,
  pathMatchesPattern,
} from "./path-impact.mjs";
import {
  DEFAULT_DELIVERY_BRANCH,
  assertBranchSafety,
  classifyProcessResult,
  executeVerificationCommands,
  formatMissingBaseError,
  isCiRunner,
  parseArgs,
  resolveFetchRefForBase,
  resolveVerificationBase,
  resolveVerificationCommand,
  runNpm,
  trackedPathsForBase,
} from "./verify-pr.mjs";
import { missingCursorSecretIgnores } from "../dev/check-agent-context-budget.mjs";

describe("explicit master hotfix delivery wiring", () => {
  const hook = readFileSync("scripts/dev/install-git-hooks.mjs", "utf8");
  const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;

  it("keeps explicit commands and checks marked receipts before skip signals", () => {
    expect(evaluateHotfixDeliveryContract(hook, scripts)).toEqual([]);
    expect(evaluateHotfixDeliveryContract(hook, { ...scripts, "hotfix:push": "git push origin master" })).not.toEqual([]);
    for (const changed of [
      hook.replace('if [ "$push_update_count" -ne 1 ]', 'if false'),
      hook.replace("git status --porcelain --untracked-files=normal", "git status --short"),
      hook.replace('node scripts/workflow/hotfix-push.mjs --hook "$PUSH_REMOTE" "$PUSH_URL" "$hotfix_updates"', 'exit 0'),
      `if [ "$CI" = "true" ]; then exit 0; fi # GITHUB_ACTIONS\n${hook}`,
    ]) {
      expect(changed).not.toBe(hook);
      expect(evaluateHotfixDeliveryContract(changed, scripts)).not.toEqual([]);
    }
  });
});

describe("agent workflow path matching", () => {
  it.each([
    ["src/lib/gen/a.ts", "src/lib/gen/**"],
    ["src/lib/gen/a.ts", "src/lib/gen/*.ts"],
    ["docs/a/b.md", "**/*.md"],
    ["config/ai_models/manifest.json", "config/ai_models/manifest.json#repairPolicies"],
    ["data/dossiers/hard/x/manifest.json", "data/dossiers/{hard,soft}/*/manifest.json"],
    [".agents/skills/x/SKILL.md", ".agents/skills/"],
  ])("matches %s against %s", (path, pattern) => {
    expect(pathMatchesPattern(path, pattern)).toBe(true);
  });

  it("normalizes Windows separators and expands braces", () => {
    expect(normalizeRepoPath("src\\lib\\db\\schema.ts")).toBe("src/lib/db/schema.ts");
    expect(expandBraces("data/{hard,soft}/x")).toEqual(["data/hard/x", "data/soft/x"]);
  });

  it("does not overmatch a single star across directories", () => {
    expect(pathMatchesPattern("src/lib/gen/deep/a.ts", "src/lib/gen/*.ts")).toBe(false);
  });

  it("keeps both sides of NUL-delimited rename and copy records", () => {
    const output = [
      "R100",
      "config/agent-workflow.json",
      "docs/agent-workflow.json",
      "C087",
      "backoffice/pages/cursor_agents.py",
      "docs/cursor_agents.py",
      "M",
      "README.md",
      "",
    ].join("\0");
    expect(parseGitNameStatus(output)).toEqual([
      "config/agent-workflow.json",
      "docs/agent-workflow.json",
      "backoffice/pages/cursor_agents.py",
      "docs/cursor_agents.py",
      "README.md",
    ]);
  });

  it("fails closed on malformed name-status output", () => {
    expect(() => parseGitNameStatus("R100\0config/agent-workflow.json\0")).toThrow(
      "missing its destination",
    );
  });
});

describe("agent workflow impact", () => {
  const inputs = loadWorkflowInputs();

  it("does not expose the retired coach mailbox as executable tooling", () => {
    for (const path of [
      "scripts/agent_bridge.py",
      "scripts/test_agent_bridge.py",
      ".agent-bridge/config.example.json",
      ".cursor/commands/bridge.md",
      ".cursor/commands/bryggagent.md",
      "docs/agent-bridge/README.md",
      "docs/agent-bridge/protocol.md",
      "docs/agent-bridge/roles/brygg.md",
      "docs/agent-bridge/roles/builder.md",
      "docs/agent-bridge/roles/merge.md",
      "docs/agent-bridge/roles/scout.md",
    ]) {
      expect(existsSync(path)).toBe(false);
    }
    const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
    expect(scripts).not.toHaveProperty("test:agent-bridge");
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).not.toContain("test:agent-bridge");
    expect(ci).toContain("npm run test:workflow");
    expect(scripts["test:workflow"]).toContain("vitest run scripts/workflow");
    for (const pattern of [
      ".agent-bridge/**",
      "scripts/agent_bridge.py",
      "scripts/test_agent_bridge.py",
    ]) {
      expect(inputs.policy.pathGroups.agent).not.toContain(pattern);
      expect(PATH_GROUP_FLOORS.agent).not.toContain(pattern);
    }
  });

  it("keeps workstation cleanup out of the PR verification profile", () => {
    expect(inputs.policy.verificationProfiles.full).not.toEqual(
      expect.arrayContaining(["clean:orphans:dry", "clean:scratch"]),
    );
  });

  it("fails the agent check if a proven Cursor secret guard is removed", () => {
    const source = readFileSync(".cursorignore", "utf8");
    expect(missingCursorSecretIgnores(source)).toEqual([]);
    expect(missingCursorSecretIgnores(source.replace(/^\.env-backups\/$/mu, ""))).toContain(
      ".env-backups/",
    );
  });

  it("orders cheaper runtime gates before the full Vitest suite", () => {
    const commands = inputs.policy.verificationProfiles.runtime;
    expect(commands.indexOf("typecheck")).toBeLessThan(commands.indexOf("test:ci"));
    expect(commands.indexOf("lint")).toBeLessThan(commands.indexOf("test:ci"));
  });

  it("finds the Cursor-agenter Backoffice surface after the skill move", () => {
    const impact = collectImpact({
      ...inputs,
      changedFiles: [".agents/skills/bug-koll/SKILL.md", "AGENTS.md"],
    });
    expect(impact.backofficePages).toContain("Cursor-agenter");
    expect(impact.commands).toContain("check:agent-context");
    expect(impact.commands).toContain("backoffice:test");
  });

  it("maps a strict schema to its hard validator", () => {
    const impact = collectImpact({
      ...inputs,
      changedFiles: ["docs/schemas/strict/dossier.schema.json"],
    });
    expect(impact.authorities.map((entry) => entry.id)).toContain("dossier-manifest-schema");
    expect(impact.commands).toContain("dossiers:validate-all");
  });

  it.each([
    "docs/schemas/strict/new.schema.json",
    "config/control-plane/new-registry.json",
    "config/backoffice/new-domain.json",
  ])("routes control-plane surface %s to its hard contract", (path) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });
    expect(impact.commands).toContain("control-plane:check");
    if (path.startsWith("docs/")) expect(impact.commands).toContain("docs:test");
  });

  it("reports runtime paths without a control-plane owner while keeping the core profile", () => {
    const impact = collectImpact({
      ...inputs,
      changedFiles: ["src/lib/new-area/deleted.ts"],
    });
    expect(impact.unmappedRuntimeFiles).toEqual(["src/lib/new-area/deleted.ts"]);
    expect(impact.commands).toContain("typecheck");
    expect(impact.commands).toContain("test:ci");
    expect(impact.commands).toContain("lint");
    expect(impact.commands).not.toContain("knip:files");
  });

  it.each([
    [
      "config/ai_models/41-tier3-stub-placeholders.env.txt",
      "generated-site-tier3-stub-placeholders",
      "Env Readiness (read-only)",
      "medium",
    ],
    ["config/ai_models/pricing.json", "ai-model-pricing", "Generation Cost", "high"],
  ])("never gives draft changes to %s a shallow verification plan", (path, id, surface, danger) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });
    const owner = inputs.policyRegistry.entries.find((entry: { id: string }) => entry.id === id);

    expect(owner).toMatchObject({
      sourceOfTruth: path,
      validator: "test:ci",
      ciStatus: "hard",
      runtimeEnforced: true,
      runtimeStatus: "wired",
      backoffice: { surface, editable: false, writePath: null, danger },
    });
    expect(impact.groups.runtime).toContain(path);
    expect(impact.authorities).toContainEqual(
      expect.objectContaining({
        id,
        sourceOfTruth: path,
        validator: "test:ci",
        runtimeStatus: "wired",
        backofficeSurface: surface,
      }),
    );
    expect(impact.unmappedRuntimeFiles).toEqual([]);
    expect(impact.unclassifiedFiles).toEqual([]);
    expect(impact.backofficePages).toContain(surface);
    expect(impact.commands).toEqual(
      expect.arrayContaining([
        "embeddings:ensure",
        "typecheck",
        "lint",
        "test:ci",
        "backoffice:test",
      ]),
    );
    expect(impact.commands).not.toContain("knip:files");
  });

  it("routes the production OpenClaw prompt tips through their runtime owner", () => {
    const path = "data/openclaw/builder-prompt-tips.md";
    const impact = collectImpact({ ...inputs, changedFiles: [path] });
    const owner = inputs.policyRegistry.entries.find(
      (entry: { id: string }) => entry.id === "openclaw-builder-prompt-tips",
    );

    expect(owner).toMatchObject({
      sourceOfTruth: path,
      validator: "test:ci",
      ciStatus: "hard",
      runtimeEnforced: true,
      runtimeStatus: "wired",
      backoffice: { surface: null, editable: false, writePath: null },
    });
    expect(impact.groups.runtime).toContain(path);
    expect(impact.authorities).toContainEqual(
      expect.objectContaining({
        id: "openclaw-builder-prompt-tips",
        sourceOfTruth: path,
        validator: "test:ci",
        runtimeStatus: "wired",
        backofficeSurface: null,
      }),
    );
    expect(impact.unmappedRuntimeFiles).not.toContain(path);
    expect(impact.backofficePages).toEqual([]);
    expect(impact.commands).toEqual(
      expect.arrayContaining(["embeddings:ensure", "typecheck", "lint", "test:ci"]),
    );
  });

  it("keeps ownerless OpenClaw debug scenarios on the fail-closed runtime core", () => {
    const path = "data/openclaw/debug-scenarios.json";
    const impact = collectImpact({ ...inputs, changedFiles: [path] });

    expect(impact.groups.runtime).toContain(path);
    expect(impact.authorities).toEqual([]);
    expect(impact.unmappedRuntimeFiles).toEqual([path]);
    expect(impact.unclassifiedFiles).toEqual([]);
    expect(impact.commands).toEqual(
      expect.arrayContaining(["embeddings:ensure", "typecheck", "lint", "test:ci"]),
    );
    expect(impact.commands).not.toContain("knip:files");
  });

  it.each([".cursorignore", ".cursorindexingignore", ".gitignore", ".worktreeinclude"])(
    "routes the root Cursor control file %s to the agent profile",
    (path) => {
      const impact = collectImpact({ ...inputs, changedFiles: [path] });
      expect(impact.unclassifiedFiles).toEqual([]);
      expect(impact.commands).toEqual(
        expect.arrayContaining(["workflow:contract", "check:agent-context"]),
      );
      expect(impact.commands).not.toContain("test:ci");
      expect(impact.commands).not.toContain("knip:files");
    },
  );

  it.each(["src/components/Foo.tsx", "tests/new.test.ts", "public/worker.js"])(
    "does not add the supplemental full profile for classified runtime path %s",
    (path) => {
      const impact = collectImpact({ ...inputs, changedFiles: [path] });
      expect(impact.commands).toEqual(expect.arrayContaining(["typecheck", "lint", "test:ci"]));
      expect(impact.commands).not.toContain("knip:files");
    },
  );

  it.each([
    "tests/new.test.ts",
    "e2e/new.spec.ts",
    "infra/service.tf",
    "drizzle/schema.ts",
    "public/worker.js",
    "vitest.config.ts",
    "tsconfig.json",
    "vercel.json",
    "next.config.ts",
    "eslint.config.mjs",
    ".github/CODEOWNERS",
    ".github/dependabot.yml",
  ])("never gives a shallow plan for repository surface %s", (path) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });
    expect(impact.commands).toContain("typecheck");
    expect(impact.commands).toContain("test:ci");
    expect(impact.commands).toContain("lint");
  });

  it("fails unknown top-level areas into runtime + full verification", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["new-zone/value.custom"] });
    expect(impact.unclassifiedFiles).toEqual(["new-zone/value.custom"]);
    expect(impact.commands).toEqual(
      expect.arrayContaining(["embeddings:ensure", "typecheck", "test:ci", "lint"]),
    );
  });

  it("makes an explicit --full request include runtime and supplemental checks", () => {
    const impact = collectImpact({
      ...inputs,
      changedFiles: ["docs/example-guide.md"],
      forceFull: true,
    });
    expect(impact.commands).toEqual(
      expect.arrayContaining(["typecheck", "lint", "test:ci", "knip:files"]),
    );
  });

  it.each([
    "docs/plans/archived/2026-08-24-openclaw-builder/STATUS.yaml",
    "docs/plans/archived/2026-08-24-openclaw-builder/diagrams/target.mmd",
    "docs/plans/archived/2026-08-24-openclaw-builder/diagrams/target.svg",
    "docs/architecture/flow.svg",
  ])("treats documentation assets as docs instead of unknown paths: %s", (path) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });
    expect(impact.unclassifiedFiles).toEqual([]);
    expect(impact.commands).not.toContain("test:ci");
    expect(impact.commands).toContain("docs:check");
  });

  // The documentation-asset classification must stay scoped to documentation
  // roots. A global `**/*.svg` or `övrigt/**` would let emit-capable dossier
  // content and the excluded code surface `övrigt/testyta` skip the fail-safe.
  // `övrigt/` is the owner's local scratch area (gitignored for new files) and
  // carries no documentation roots any more.
  it.each([
    "deploy/cluster.yaml",
    "data/dossiers/hard/demo/public/icon.svg",
    "övrigt/testyta/docker-compose.yml",
  ])("still fails a non-documentation asset into full verification: %s", (path) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });
    expect(impact.commands).toContain("test:ci");
    expect(impact.commands).toContain("knip:files");
  });

  it("runs the isolated preview-host package guards", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["preview-host/src/server.js"] });
    expect(impact.commands).toContain("preview-host:verify");
  });

  it("routes Backoffice dependency changes to Python tests", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["requirements.backoffice.txt"] });
    expect(impact.commands).toContain("backoffice:test");
    expect(impact.commands).toContain("baseline-deps:verify");
  });

  it("treats the Node runtime version as a full runtime change", () => {
    const impact = collectImpact({ ...inputs, changedFiles: [".node-version"] });
    expect(impact.commands).toEqual(
      expect.arrayContaining(["embeddings:ensure", "typecheck", "test:ci", "lint", "knip:files"]),
    );
  });

  it.each(["package.json", "package-lock.json"])(
    "runs product verification for dependency owner %s",
    (path) => {
      const impact = collectImpact({ ...inputs, changedFiles: [path] });
      expect(impact.commands).toEqual(expect.arrayContaining(["typecheck", "test:ci", "lint"]));
    },
  );

  it.each([
    ["requirements.backoffice.dev.txt", "backoffice:test"],
    ["requirements.dbtest.txt", "db:blob-sync-unit"],
    ["requirements.genlogs.txt", "observability:test"],
  ])("routes Python dependency surface %s to %s", (path, command) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });
    expect(impact.commands).toContain(command);
    expect(impact.commands).toContain("lint");
  });

  it.each(["e2e/deploy/new.smoke.spec.ts", "playwright.deploy-smoke.config.ts"])(
    "gives Playwright surface %s an explicit discovery contract",
    (path) => {
      const impact = collectImpact({ ...inputs, changedFiles: [path] });
      expect(impact.commands).toContain("test:e2e:contract");
    },
  );

  it("reports manual validators without executing them", () => {
    const impact = collectImpact({
      ...inputs,
      changedFiles: ["config/env-policy.json"],
    });
    expect(impact.manualValidators).toContain("env:audit");
  });

  it("does not let editable group overlap hide product or unknown paths", () => {
    const weakenedPolicy = structuredClone(inputs.policy);
    weakenedPolicy.pathGroups = Object.fromEntries(
      Object.keys(weakenedPolicy.pathGroups).map((group) => [
        group,
        group === "docs" ? ["**"] : ["__never__/**"],
      ]),
    );

    for (const path of ["src/components/Foo.tsx", "new-zone/value.custom"]) {
      const impact = collectImpact({ ...inputs, policy: weakenedPolicy, changedFiles: [path] });
      expect(impact.commands, path).toEqual(
        expect.arrayContaining(["typecheck", "test:ci", "lint"]),
      );
    }
  });

  it("routes an unknown path through every separately owned test harness", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["new-zone/value.custom"] });

    expect(impact.unclassifiedFiles).toEqual(["new-zone/value.custom"]);
    expect(impact.commands).toEqual(
      expect.arrayContaining([
        "test:discovery:check",
        "test:ci",
        "backoffice:test",
        "db:blob-sync-unit",
        "observability:test",
        "preview-host:verify",
        "test:e2e:contract",
      ]),
    );
  });

  it("routes an unprotected backlog edit to its validators without the full profile", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["BUG-SWARM-BACKLOG.md"] });
    expect(impact.protectedFiles).toEqual([]);
    expect(impact.commands).toEqual(
      expect.arrayContaining(["docs:check", "check:bug-backlog", "canvas:check"]),
    );
    expect(impact.commands).not.toContain("knip:files");
    expect(impact.commands).not.toContain("test:ci");
  });

  it("keeps ordinary documentation changes on the docs-only plan", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    expect(impact.commands).toEqual(
      expect.arrayContaining(["workflow:contract", "docs:check", "docs:links"]),
    );
    expect(impact.commands).not.toContain("typecheck");
    expect(impact.commands).not.toContain("test:ci");
    expect(impact.commands).not.toContain("lint");
  });
});

describe("agent workflow branch safety", () => {
  const policy = loadWorkflowInputs().policy;

  it("allows ordinary work on master when the policy is open", () => {
    expect(() =>
      assertBranchSafety({
        branch: "master",
        head: "a".repeat(40),
        policy,
        env: { NODE_ENV: "test" },
      }),
    ).not.toThrow();
  });

  it("allows an explicit reasoned break-glass", () => {
    expect(() =>
      assertBranchSafety({
        branch: "master",
        head: "a".repeat(40),
        policy,
        env: {
          NODE_ENV: "test",
          SAJTMASKIN_BREAK_GLASS: "1",
          SAJTMASKIN_BREAK_GLASS_REASON: "Akut återställning av trasig mergegrind",
        },
      }),
    ).not.toThrow();
  });

  it("does not require a branch-name prefix when the policy list is empty", () => {
    const baseEnv = {
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_ACTOR: "octocat",
    };
    expect(evaluateCiBranch(policy, { ...baseEnv, GITHUB_HEAD_REF: "fix/safe-change" })).toBeNull();
    expect(evaluateCiBranch(policy, { ...baseEnv, GITHUB_HEAD_REF: "tmp/hidden-rule" })).toBeNull();
    expect(
      evaluateCiBranch(policy, { ...baseEnv, GITHUB_HEAD_REF: "simplify-agent-workflow" }),
    ).toBeNull();
    expect(
      evaluateCiBranch(policy, {
        ...baseEnv,
        GITHUB_BASE_REF: "master",
        GITHUB_HEAD_REF: "sand/ocb-p0-1bbc",
      }),
    ).toBeNull();
  });

  it("keeps the explicit Dependabot branch exception", () => {
    expect(
      evaluateCiBranch(policy, {
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_ACTOR: "dependabot[bot]",
        GITHUB_HEAD_REF: "dependabot/npm_and_yarn/example-1.2.3",
      }),
    ).toBeNull();
  });
});

describe("local base freshness", () => {
  it("treats only exact true runner signals as CI", () => {
    expect(isCiRunner({ CI: "true" })).toBe(true);
    expect(isCiRunner({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(isCiRunner({ CI: "false" })).toBe(false);
    expect(isCiRunner({ CI: "0" })).toBe(false);
    expect(isCiRunner({})).toBe(false);
  });

  it("includes source and destination paths when verify:pr sees a rename", () => {
    const git = () => ({
      stdout: "R100\0config/agent-workflow.json\0docs/agent-workflow.json\0",
    });
    expect(trackedPathsForBase("origin/master", git)).toEqual([
      "config/agent-workflow.json",
      "docs/agent-workflow.json",
    ]);
  });
  it("plans the exact committed head without silently including working-tree changes", () => {
    const calls: string[][] = [];
    const git = (args: string[]) => { calls.push(args); return { stdout: "M\0scripts/workflow/bugpass.mjs\0" }; };
    expect(trackedPathsForBase("a".repeat(40), git, "b".repeat(40))).toEqual(["scripts/workflow/bugpass.mjs"]);
    expect(calls[0].slice(-2)).toEqual(["a".repeat(40), "b".repeat(40)]);
    expect(parseArgs(["--plan", "--committed"]).committed).toBe(true);
    expect(() => parseArgs(["--committed"])).toThrow(/plan-only/);
  });
});

describe("verify:pr base resolution", () => {
  const policy = { trunk: "master" };

  it("defaultar vanligt arbete till leveransgrenen preview, inte trunk", () => {
    expect(DEFAULT_DELIVERY_BRANCH).toBe("preview");
    expect(resolveVerificationBase({ explicitBase: null, branch: "fix/example", policy })).toBe(
      "origin/preview",
    );
  });

  it("låter explicit --base vinna, inklusive origin/master för produktionsgranskning", () => {
    expect(
      resolveVerificationBase({
        explicitBase: "origin/master",
        branch: "fix/example",
        policy,
      }),
    ).toBe("origin/master");
    expect(
      resolveVerificationBase({
        explicitBase: "origin/preview",
        branch: "fix/example",
        policy,
      }),
    ).toBe("origin/preview");
  });

  it("byter inte tyst till produktionsbas bara för att den lokala branchen heter master", () => {
    expect(resolveVerificationBase({ explicitBase: null, branch: "master", policy })).toBe(
      "origin/preview",
    );
  });

  it("respekterar en explicit lokal snapshot", () => {
    expect(
      resolveVerificationBase({
        explicitBase: "HEAD~1",
        branch: "fix/x",
        policy,
      }),
    ).toBe("HEAD~1");
  });

  it("hämtar den bas som faktiskt valts — origin/preview ska inte fetcha master", () => {
    expect(resolveFetchRefForBase("origin/preview")).toBe("preview");
    expect(resolveFetchRefForBase("origin/master")).toBe("master");
    expect(resolveFetchRefForBase("origin/release/2026-10")).toBe("release/2026-10");
    expect(resolveFetchRefForBase("refs/remotes/origin/release/x")).toBe("release/x");
    expect(resolveFetchRefForBase("preview")).toBeNull();
    expect(resolveFetchRefForBase("HEAD~1")).toBeNull();
    expect(resolveFetchRefForBase("local-tag")).toBeNull();
    expect(resolveFetchRefForBase("refs/heads/local-branch")).toBeNull();
    expect(resolveFetchRefForBase("upstream/main")).toBeNull();
    expect(resolveFetchRefForBase("abcdef1")).toBeNull();
    expect(resolveFetchRefForBase("")).toBeNull();
  });

  it("beskriver saknad lokal bas-ref med rätt fetch-mål", () => {
    expect(formatMissingBaseError("origin/preview")).toContain("git fetch origin preview");
    expect(formatMissingBaseError("origin/preview")).not.toContain("git fetch origin master");
    expect(formatMissingBaseError("origin/master")).toContain("git fetch origin master");
    expect(formatMissingBaseError("HEAD~1")).not.toContain("git fetch origin HEAD~1");
  });

  it("läser --base ur parseArgs", () => {
    expect(parseArgs(["--base", "origin/preview"]).base).toBe("origin/preview");
    expect(parseArgs([]).base).toBeNull();
  });
});

describe("verify:pr command execution", () => {
  it("uses fail-fast by default and exposes an explicit diagnostic override", () => {
    expect(parseArgs([]).keepGoing).toBe(false);
    expect(parseArgs(["--keep-going"]).keepGoing).toBe(true);
  });

  it("uses the resource-capped test profile only outside CI", () => {
    expect(resolveVerificationCommand("test:ci", {})).toBe("test:pr");
    expect(resolveVerificationCommand("test:ci", { CI: "true" })).toBe("test:ci");
    expect(resolveVerificationCommand("test:ci", { GITHUB_ACTIONS: "true" })).toBe("test:ci");
    expect(resolveVerificationCommand("lint", {})).toBe("lint");
  });

  it("stops after the first failed command and reports what was skipped", () => {
    const calls: string[] = [];
    const execution = executeVerificationCommands(["first", "broken", "later"], (command) => {
      calls.push(command);
      return { signal: null, status: command === "broken" ? 7 : 0 };
    });

    expect(calls).toEqual(["first", "broken"]);
    expect(execution.passed).toEqual(["first"]);
    expect(execution.failures).toEqual([
      { command: "broken", outcome: { kind: "exit", status: 7 } },
    ]);
    expect(execution.skipped).toEqual(["later"]);
  });

  it("continues only when --keep-going was explicitly requested", () => {
    const calls: string[] = [];
    const execution = executeVerificationCommands(
      ["first", "broken", "later"],
      (command) => {
        calls.push(command);
        return { signal: null, status: command === "broken" ? 7 : 0 };
      },
      { keepGoing: true },
    );

    expect(calls).toEqual(["first", "broken", "later"]);
    expect(execution.passed).toEqual(["first", "later"]);
    expect(execution.failures).toHaveLength(1);
    expect(execution.skipped).toEqual([]);
  });

  it("fails closed on a real spawn error", () => {
    const result = spawnSync(`sajtmaskin-missing-command-${process.pid}`, []);
    expect(classifyProcessResult(result)).toEqual({ kind: "spawn-error", error: result.error });
    expect(result.error).toMatchObject({ code: "ENOENT" });
  });

  it("classifies signal termination as an interrupted process", () => {
    expect(classifyProcessResult({ signal: "SIGTERM", status: null })).toEqual({
      kind: "signal",
      signal: "SIGTERM",
    });
  });

  it.each([0, 7])("preserves the normal exit status %i", (status) => {
    expect(classifyProcessResult({ signal: null, status })).toEqual({ kind: "exit", status });
  });

  it("starts the Windows npm command through a shell", () => {
    const calls: Array<{
      command: string;
      args: string[];
      options: Record<string, unknown>;
    }> = [];
    const spawnCommand = ((
      command: string,
      args: readonly string[],
      options: Record<string, unknown>,
    ) => {
      calls.push({ command, args: [...args], options });
      return { error: undefined, signal: null, status: 0 } as never;
    }) as unknown as typeof spawnSync;
    const result = runNpm(
      ["run", "workflow:contract"],
      { inherit: true },
      {
        platform: "win32",
        spawnCommand,
      },
    );

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      {
        command: "npm.cmd",
        args: ["run", "workflow:contract"],
        options: expect.objectContaining({ shell: true, stdio: "inherit" }),
      },
    ]);
  });
});

describe("agent workflow repository contract", () => {
  it("validates the actual CI and trusted-controller checkout inputs", () => {
    expect(evaluateWorkflowCheckouts(readFileSync(".github/workflows/ci.yml", "utf8"))).toEqual([]);
    expect(evaluateWorkflowCheckouts(
      readFileSync(".github/workflows/dependabot-automerge.yml", "utf8"),
      { trustedDefaultBranch: true },
    )).toEqual([]);
  });

  it.each([
    "${{ steps.pr.outputs.head }}",
    "${{ github.event.pull_request.head.sha }}",
    "preview",
    "",
  ])("rejects an unsafe controller ref even with the trusted ref in a comment: %s", (ref) => {
    const source = readFileSync(".github/workflows/dependabot-automerge.yml", "utf8");
    const trustedRef = "ref: ${{ github.event.repository.default_branch }}";
    const candidate = source.replace(trustedRef, `ref: '${ref}' # ${trustedRef}`);
    expect(candidate).not.toBe(source);
    expect(evaluateWorkflowCheckouts(candidate, { trustedDefaultBranch: true })).toContain(
      "workflow job classify checkout must use the trusted default branch",
    );
  });

  it("does not treat a comment as the controller's credentials setting", () => {
    const source = readFileSync(".github/workflows/dependabot-automerge.yml", "utf8");
    const candidate = source.replace("persist-credentials: false", "# persist-credentials: false");
    expect(candidate).not.toBe(source);
    expect(evaluateWorkflowCheckouts(candidate, { trustedDefaultBranch: true })).toContain(
      "workflow job classify checkout must disable persisted GitHub credentials",
    );
  });

  it.each(["", "persist-credentials: true", "persist-credentials: '${{ false }}'"])(
    "requires disabled credentials on every checkout, ignoring decoy settings: %s",
    (unsafeInput) => {
      const source = `jobs:
  safe:
    steps:
      - uses: actions/checkout@v7
        with: { persist-credentials: false }
  unsafe:
    steps:
      - uses: actions/checkout@v6
        with: { ${unsafeInput} }
      - uses: example/other-action@v1
        with: { persist-credentials: false }
      - run: |
          echo 'persist-credentials: false'
          # persist-credentials: false
`;
      expect(evaluateWorkflowCheckouts(source)).toEqual([
        "workflow job unsafe checkout must disable persisted GitHub credentials",
      ]);
    },
  );

  it("checks every trusted-controller checkout, including later steps", () => {
    const source = readFileSync(".github/workflows/dependabot-automerge.yml", "utf8");
    const candidate = `${source}\n      - uses: actions/checkout@v7\n        with:\n          ref: \${{ steps.pr.outputs.head }}\n          persist-credentials: false\n`;
    expect(evaluateWorkflowCheckouts(candidate, { trustedDefaultBranch: true })).toContain(
      "workflow job classify checkout must use the trusted default branch",
    );
  });

  it("accepts equivalent YAML formatting and quoted action inputs", () => {
    const source = `jobs:
  classify:
    steps:
      - with: { 'persist-credentials': 'false', ref: '\${{github.event.repository.default_branch}}' }
        uses: 'actions/checkout@v7' # checkout remains safe after reformatting
`;
    expect(evaluateWorkflowCheckouts(source, { trustedDefaultBranch: true })).toEqual([]);
    expect(evaluateWorkflowCheckouts(source)).toEqual([]);
  });

  it.each([
    "jobs: [\n",
    "",
    "jobs: {}\n",
    "jobs:\n  classify:\n    steps:\n      - run: |\n          uses: actions/checkout@v7\n          persist-credentials: false\n",
  ])("rejects invalid or missing executable checkout configuration: %s", (source) => {
    expect(evaluateWorkflowCheckouts(source)).not.toEqual([]);
    expect(evaluateWorkflowCheckouts(source, { trustedDefaultBranch: true })).not.toEqual([]);
  });

  it("keeps GITHUB_TOKEN read-only in the trusted Dependabot controller", () => {
    const source = readFileSync(".github/workflows/dependabot-automerge.yml", "utf8");
    expect(evaluateTrustedControllerPermissions(source)).toEqual([]);
    for (const permission of [
      "write-all",
      "{ contents: write }",
      "{ actions: 'write' }",
      "{ contents: read, actions: write }",
    ]) {
      expect(evaluateTrustedControllerPermissions(
        `permissions: ${permission}\njobs: {}\n`,
      )).not.toEqual([]);
      expect(evaluateTrustedControllerPermissions(
        `permissions: { contents: read }\njobs:\n  gate:\n    permissions: ${permission}\n`,
      )).not.toEqual([]);
    }
    expect(evaluateTrustedControllerPermissions("jobs: {}\n")).not.toEqual([]);
    expect(evaluateTrustedControllerPermissions("permissions: [\n")).not.toEqual([]);
  });

  it("keeps the PR base guard an edited-only drafter that never runs PR code", () => {
    const source = readFileSync(".github/workflows/pr-base-guard.yml", "utf8");
    expect(evaluatePrBaseGuardWorkflow(source)).toEqual([]);
    const replaceOnce = (search: string, replacement: string) => {
      const candidate = source.replace(search, replacement);
      expect(candidate).not.toBe(source);
      return candidate;
    };
    const jobConcurrency =
      "    concurrency:\n      group: pr-base-guard-${{ github.event.pull_request.number }}\n      cancel-in-progress: false\n";

    const weakened = [
      replaceOnce("  pull_request_target:\n", "  pull_request:\n"),
      replaceOnce("types: [edited]", "types: [edited, synchronize]"),
      replaceOnce("types: [edited]", "types: [edited]\n    branches: [preview]"),
      replaceOnce("  contents: write\n", "  contents: read\n"),
      replaceOnce("  pull-requests: write\n", "  pull-requests: write\n  actions: write\n"),
      replaceOnce("  pull-requests: write\n", "  pull-requests: write\n  workflows: write\n"),
      replaceOnce("  pull-requests: write\n", "  pull-requests: write\n  statuses: write\n"),
      replaceOnce(
        "permissions:\n  contents: write\n  pull-requests: write\n",
        "permissions: write-all\n",
      ),
      replaceOnce("    timeout-minutes: 5\n", "    timeout-minutes: 5\n    permissions: write-all\n"),
      replaceOnce("    steps:\n", "    steps:\n      - uses: actions/checkout@v7\n"),
      replaceOnce(
        "    steps:\n",
        "    steps:\n      - uses: actions/checkout@v7\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n",
      ),
      replaceOnce("    timeout-minutes: 5\n", "    timeout-minutes: 5\n    container: node:24\n"),
      replaceOnce('"$FROM_BASE" "$TO_BASE"', '"${{ github.event.changes.base.ref.from }}" "$TO_BASE"'),
      replaceOnce(
        "TO_BASE: ${{ github.event.pull_request.base.ref }}",
        "TO_BASE: ${{ github.event.pull_request.head.ref }}",
      ),
      replaceOnce("GH_TOKEN: ${{ github.token }}", "GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}"),
      replaceOnce(
        "if: github.event.changes.base != null && github.event.pull_request.state == 'open'",
        "if: github.event.pull_request.state == 'open'",
      ),
      replaceOnce(jobConcurrency, ""),
      replaceOnce("cancel-in-progress: false", "cancel-in-progress: true"),
      replaceOnce(
        "jobs:\n",
        "concurrency:\n  group: pr-base-guard-${{ github.event.pull_request.number }}\n\njobs:\n",
      ),
      replaceOnce("        env:\n", "        continue-on-error: true\n        env:\n"),
      replaceOnce('gh pr ready --undo "$PR_NUMBER"', 'gh pr view "$PR_NUMBER"'),
    ];
    for (const candidate of weakened) {
      expect(evaluatePrBaseGuardWorkflow(candidate).length).toBeGreaterThan(0);
    }
    expect(evaluatePrBaseGuardWorkflow(undefined)).not.toEqual([]);
    expect(evaluatePrBaseGuardWorkflow("on: [\n")).not.toEqual([]);
  });

  it("allows pull_request_target only in reviewed trusted controllers", () => {
    const source = "on:\n  pull_request_target:\n    types: [edited]\njobs: {}\n";
    expect(
      evaluatePullRequestTargetWorkflows([
        { name: "pr-base-guard.yml", source },
        { name: "dependabot-automerge.yml", source },
      ]),
    ).toEqual([]);
    for (const candidate of [
      source,
      "on: pull_request_target\njobs: {}\n",
      "on: [push, pull_request_target]\njobs: {}\n",
    ]) {
      expect(
        evaluatePullRequestTargetWorkflows([{ name: "pr-base-guard.yaml", source: candidate }])
          .length,
      ).toBeGreaterThan(0);
    }
  });

  it("keeps policy, CI, hooks, routers and registries in sync", () => {
    expect(evaluateWorkflowContract().errors).toEqual([]);
  });

  it("keeps CI scope fail-closed and live database jobs strictly read-only", () => {
    const source = readFileSync(".github/workflows/ci.yml", "utf8");
    const packageScripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
    expect(evaluateCiScopeWorkflow(source, packageScripts)).toEqual([]);
    const replaceOnce = (search: string, replacement: string) => {
      const candidate = source.replace(search, replacement);
      expect(candidate).not.toBe(source);
      return candidate;
    };

    const weakened = [
      replaceOnce("reopened, ready_for_review", "reopened"),
      replaceOnce(
        "types: [opened, synchronize, reopened, ready_for_review, labeled]",
        "types: [opened, synchronize, reopened, ready_for_review]",
      ),
      replaceOnce('    - cron: "41 2 * * 1"', '    - cron: "41 */6 * * 1"'),
      replaceOnce("timeout-minutes: 40\n", "timeout-minutes: 360\n"),
      replaceOnce(
        'SAJTMASKIN_PR_LABELS: "${{ toJSON(github.event.pull_request.labels.*.name) }}"\n',
        "",
      ),
      replaceOnce(
        "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
        "cancel-in-progress: true",
      ),
      replaceOnce("group: ci-${{ github.event.pull_request.number || github.run_id }}", "group: ci-${{ github.run_id }}"),
      replaceOnce("group: ci-${{ github.event.pull_request.number || github.run_id }}", "group: ci-${{ github.ref }}"),
      replaceOnce(
        "run_preview_host: ${{ steps.classify.outputs.run_preview_host }}",
        "run_preview_host: ${{ steps.classify.outputs.safe_docs_only }}",
      ),
      replaceOnce("github.ref == 'refs/heads/master'", "github.ref == 'refs/heads/feature'"),
      replaceOnce(
        "needs.scope.result != 'success' || needs.scope.outputs.run_heavy != 'false'",
        "needs.scope.outputs.run_heavy == 'true'",
      ),
      replaceOnce(
        "if: ${{ !cancelled() }}\n    # Docs-kvitto på ubuntu-slim",
        "if: ${{ !cancelled() && needs.scope.outputs.run_heavy == 'true' }}\n    # Docs-kvitto på ubuntu-slim",
      ),
      replaceOnce(
        "if: ${{ !cancelled() }}\n    # Tung profil. Kvitto på ubuntu-slim",
        "if: ${{ !cancelled() && needs.scope.outputs.run_heavy == 'true' }}\n    # Tung profil. Kvitto på ubuntu-slim",
      ),
      replaceOnce(
        "needs.scope.result != 'success' || needs.scope.outputs.safe_docs_only != 'true'",
        "needs.scope.result != 'success' || needs.scope.outputs.run_heavy != 'false'",
      ),
      replaceOnce(
        "      RUN_STANDARD: ${{ needs.scope.result != 'success' || needs.scope.outputs.safe_docs_only != 'true' }}",
        "      RUN_STANDARD: ${{ needs.scope.outputs.safe_docs_only != 'true' }}",
      ),
      replaceOnce(
        "runs-on: ${{ (needs.scope.result == 'success' && needs.scope.outputs.safe_docs_only == 'true') && 'ubuntu-slim' || 'ubuntu-latest' }}",
        "runs-on: ${{ (needs.scope.result == 'success' && needs.scope.outputs.run_heavy == 'false') && 'ubuntu-slim' || 'ubuntu-latest' }}",
      ),
      replaceOnce(
        "runs-on: ${{ (needs.scope.result == 'success' && needs.scope.outputs.run_heavy == 'false') && 'ubuntu-slim' || 'ubuntu-latest' }}",
        "runs-on: ubuntu-slim",
      ),
      replaceOnce(
        "runs-on: ${{ (needs.scope.result == 'success' && needs.scope.outputs.run_heavy == 'false') && 'ubuntu-slim' || 'ubuntu-latest' }}",
        "runs-on: ${{ needs.scope.outputs.run_heavy == 'false' && 'ubuntu-slim' || 'ubuntu-latest' }}",
      ),
      replaceOnce(
        "runs-on: ${{ (needs.scope.result == 'success' && needs.scope.outputs.run_preview_host == 'false') && 'ubuntu-slim' || 'ubuntu-latest' }}",
        "runs-on: ubuntu-slim",
      ),
      replaceOnce("      checks: read\n", "      checks: write\n"),
      replaceOnce("      pull-requests: read\n    runs-on: ubuntu-slim", "      pull-requests: read\n      statuses: read\n    runs-on: ubuntu-slim"),
      replaceOnce("  quality-tests:\n    needs: scope\n    if: ${{ !cancelled() && (needs.scope.result != 'success' || needs.scope.outputs.run_heavy != 'false') }}\n    runs-on: ubuntu-latest", "  quality-tests:\n    needs: scope\n    if: ${{ !cancelled() && (needs.scope.result != 'success' || needs.scope.outputs.run_heavy != 'false') }}\n    runs-on: ubuntu-slim"),
      replaceOnce(
        "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
        "cancel-in-progress: ${{ github.event_name == 'pull_request' || true }}",
      ),
      replaceOnce(
        "(github.ref == 'refs/heads/master' || github.ref == 'refs/heads/preview') && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')",
        "(github.ref == 'refs/heads/master' || github.ref == 'refs/heads/preview') && (github.event_name == 'push' || github.event_name == 'workflow_dispatch' || true)",
      ),
      replaceOnce(
        "    # en stale concurrency-cancelled PR-run dö i stället för att leva vidare.\n    if: ${{ !cancelled() }}",
        "    # en stale concurrency-cancelled PR-run dö i stället för att leva vidare.\n    if: ${{ always() }}",
      ),
      replaceOnce("run: npm run docs:test", "run: npm run test:ci"),
      replaceOnce("run: npm run test:e2e:contract", "run: echo e2e-contract-skipped"),
      replaceOnce(
        "  dead-code:\n    needs: scope\n    if: ${{ !cancelled() }}",
        "  dead-code:\n    if: ${{ !cancelled() }}",
      ),
      replaceOnce(
        "      - name: Orphan-file gate (blocking)\n        if: ${{ env.RUN_HEAVY == 'true' }}\n        run: npm run knip:files",
        "      - name: Orphan-file gate (blocking)\n        run: npm run knip:files",
      ),
      replaceOnce(
        "  prod-migrations-applied:\n",
        "  prod-migrations-apply:\n    runs-on: ubuntu-latest\n    steps: []\n\n  prod-migrations-applied:\n",
      ),
      replaceOnce(
        "  prod-migrations-applied:\n    if:",
        "  prod-migrations-applied:\n    needs: prod-migrations-apply\n    if:",
      ),
      replaceOnce(
        '            echo "::error::POSTGRES_URL_PROD saknas på huvudrepot — prod-ledgern kan inte verifieras (false-green-risk)."\n            exit 1',
        '            echo "::warning::prod-ledgern verifierades inte"\n            exit 0',
      ),
      replaceOnce(
        "run: node scripts/db/check-db-env-target.mjs --expect=prod",
        "run: node scripts/db/check-db-env-target.mjs --expect=dev",
      ),
      replaceOnce(
        "run: node scripts/db/check-migrations-applied.mjs",
        "run: npx tsx scripts/db/run-migrations.ts",
      ),
      replaceOnce(
        '          DB_SSL_REJECT_UNAUTHORIZED: "false"\n\n  # Read-only dev↔prod-paritet.',
        '          DB_SSL_REJECT_UNAUTHORIZED: "false"\n          DB_ALLOW_PROD_LIKE_WRITE: "1"\n\n  # Read-only dev↔prod-paritet.',
      ),
      ...[
        "npx tsx scripts/db/run-migrations.ts",
        "node scripts/db/migrate-prod.mjs --reason=x",
        "npm run db:migrate:prod -- --reason=x",
        "npm run db:init",
        "npm run db:ensure",
        "npm run db:perf-indexes",
      ].map((command) =>
        replaceOnce("run: npm run db:schema-parity -- --require", `run: ${command}`),
      ),
    ];
    for (const candidate of weakened) {
      expect(evaluateCiScopeWorkflow(candidate, packageScripts).length).toBeGreaterThan(0);
    }
    expect(
      evaluateCiScopeWorkflow(source, {
        ...packageScripts,
        "test:e2e:contract": "true",
      }),
    ).toContain("test:e2e:contract must retain its exact Playwright discovery command");
    expect(
      evaluateCiScopeWorkflow(
        replaceOnce("run: npm run test:stability:blocking", "run: npm run test:followup-contract"),
        packageScripts,
      ),
    ).toContain("heavy quality-core must be the single blocking owner of deterministic stability contracts");
    expect(
      evaluateCiScopeWorkflow(source, {
        ...packageScripts,
        "test:stability:blocking": "true",
      }),
    ).toContain("test:stability:blocking must run the explicit deterministic stability subset");
    expect(
      evaluateCiScopeWorkflow(
        replaceOnce(
          "        continue-on-error: true\n        run: npm run check:terms",
          "        run: npm run check:terms",
        ),
        packageScripts,
      ),
    ).toContain("quality-contracts must preserve exactly one nonblocking advisory terminology scan");
  });

  it("keeps the trusted controller import graph free of npm packages", () => {
    expect(
      collectEsmSpecifiers(readFileSync("scripts/ci/dependabot-automerge.mjs", "utf8")),
    ).toEqual(
      expect.arrayContaining([
        "node:fs",
        "node:path",
        "node:url",
        "node:util",
      ]),
    );
    expect(evaluateTrustedControllerImportGraph()).toEqual([]);
    expect(
      evaluateDependencyFreeImportGraph(
        {
          "scripts/ci/dependabot-automerge.mjs":
            'import { requiredCheckOwnerSpec } from "../workflow/check-contract.mjs";\n',
          "scripts/workflow/check-contract.mjs":
            'import Ajv2020 from "ajv/dist/2020.js";\nimport yaml from "js-yaml";\n',
        },
        ["scripts/ci/dependabot-automerge.mjs"],
      ),
    ).toEqual(
      expect.arrayContaining([
        "scripts/workflow/check-contract.mjs imports non-node package 'ajv/dist/2020.js'",
        "scripts/workflow/check-contract.mjs imports non-node package 'js-yaml'",
      ]),
    );
  });

  it("runs secretless DB/Blob Python PR validation on preview and master", () => {
    const blob = readFileSync(".github/workflows/db-blob-sync-check.yml", "utf8");
    const parity = readFileSync(".github/workflows/db-schema-parity.yml", "utf8");
    expect(blob).toContain("  pull_request:\n    branches: [preview, master]");
    for (const branches of ["master", "preview", "preview, master, feature"]) {
      const candidate = blob.replace("branches: [preview, master]", `branches: [${branches}]`);
      expect(candidate).not.toBe(blob);
      expect(evaluateSecretWorkflowDispatches(candidate, parity).length).toBeGreaterThan(0);
    }
  });

  it("scopes DB/Blob PR smoke to its exact executable inputs", () => {
    const blob = readFileSync(".github/workflows/db-blob-sync-check.yml", "utf8");
    const parity = readFileSync(".github/workflows/db-schema-parity.yml", "utf8");
    expect(evaluateSecretWorkflowDispatches(blob, parity)).toEqual([]);
    const replaceOnce = (search: string, replacement: string) => {
      const candidate = blob.replace(search, replacement);
      expect(candidate).not.toBe(blob);
      return candidate;
    };

    const weakened = [
      replaceOnce('      - ".github/workflows/db-blob-sync-check.yml"\n', ""),
      replaceOnce('      - "requirements.dbtest.txt"\n', ""),
      replaceOnce('      - "scripts/db/**/*.py"', '      - "scripts/db/**"'),
      replaceOnce(
        "  push:\n    branches: [master]",
        "  push:\n    branches: [master]\n    paths: [scripts/db/**]",
      ),
      replaceOnce("-r requirements.dbtest.txt", "-r requirements.backoffice.txt"),
      replaceOnce("python -m unittest test_pydatabastest -v", "python -m unittest -v"),
      replaceOnce(
        "      - name: Validate gate script (pull_request, no credentials)\n        if: ${{ github.event_name == 'pull_request' }}\n        # No secrets are injected here, so the PR's (untrusted) script can never run\n        # with production credentials. Each DB/blob target SKIPs with a WARN; this step\n        # only validates that the script parses and runs.\n        run: python scripts/db/pydatabastest.py --ci",
        "      - name: Validate gate script (pull_request, no credentials)\n        if: ${{ github.event_name == 'pull_request' }}\n        run: python scripts/db/pydatabastest.py --json",
      ),
      replaceOnce(
        "        run: python scripts/db/pydatabastest.py --ci\n        env:",
        "        run: python scripts/db/pydatabastest.py --ci\n        continue-on-error: true\n        env:",
      ),
      replaceOnce(
        '            echo "::error::POSTGRES_URL_DEV, POSTGRES_URL_PROD och/eller BLOB_READ_WRITE_TOKEN saknas på huvudrepot — live-gaten kan inte verifieras (false-green-risk)."\n            exit 1',
        '            echo "::warning::live-gaten verifierades inte"\n            exit 0',
      ),
      replaceOnce(
        "if: ${{ steps.creds.outputs.present == 'true' && github.ref == 'refs/heads/master' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}",
        "if: ${{ github.ref == 'refs/heads/master' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}",
      ),
      replaceOnce(
        "          BLOB_READ_WRITE_TOKEN: ${{ secrets.BLOB_READ_WRITE_TOKEN }}\n        run: |",
        "        run: |",
      ),
    ];
    for (const candidate of weakened) {
      expect(evaluateSecretWorkflowDispatches(candidate, parity).length).toBeGreaterThan(0);
    }
  });

  it("rejects unsafe manual refs and pins scheduled parity to master read-only code", () => {
    const blob = readFileSync(".github/workflows/db-blob-sync-check.yml", "utf8");
    const parity = readFileSync(".github/workflows/db-schema-parity.yml", "utf8");
    expect(evaluateSecretWorkflowDispatches(blob, parity)).toEqual([]);
    const replaceOnce = (source: string, search: string, replacement: string) => {
      const candidate = source.replace(search, replacement);
      expect(candidate).not.toBe(source);
      return candidate;
    };

    const weakened = [
      [
        replaceOnce(
          blob,
          "if: ${{ github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/master' }}",
          "if: ${{ github.event_name == 'workflow_dispatch' }}",
        ),
        parity,
      ],
      [
        replaceOnce(
          blob,
          "if: ${{ github.event_name == 'pull_request' || (github.ref == 'refs/heads/master' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')) }}",
          "if: ${{ github.event_name != 'workflow_dispatch' || true }}",
        ),
        parity,
      ],
      [
        replaceOnce(
          blob,
          "if: ${{ github.ref == 'refs/heads/master' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}",
          "if: ${{ github.event_name != 'pull_request' }}",
        ),
        parity,
      ],
      [
        replaceOnce(
          blob,
          "          exit 1\n\n  db-blob-sync:",
          "          exit 0\n\n  db-blob-sync:",
        ),
        parity,
      ],
      [
        blob,
        replaceOnce(
          parity,
          "if: ${{ github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/master' }}",
          "if: ${{ github.event_name == 'workflow_dispatch' }}",
        ),
      ],
      [
        blob,
        replaceOnce(
          parity,
          "if: ${{ github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master') }}",
          "if: ${{ github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' }}",
        ),
      ],
      [
        blob,
        replaceOnce(
          parity,
          "if: ${{ github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master') }}",
          "if: ${{ github.ref == 'refs/heads/master' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') }}",
        ),
      ],
      [blob, replaceOnce(parity, "  schedule:\n", "  push:\n")],
      [blob, replaceOnce(parity, "          ref: master", "          ref: preview")],
      [
        blob,
        replaceOnce(
          parity,
          '            echo "::error::POSTGRES_URL_DEV och/eller POSTGRES_URL_PROD saknas på huvudrepot — schema-paritet kan inte verifieras. Sätt dem: gh secret set POSTGRES_URL_DEV / POSTGRES_URL_PROD"\n            exit 1',
          '            echo "::warning::schema-paritet verifierades inte"\n            exit 0',
        ),
      ],
      [
        blob,
        replaceOnce(
          parity,
          "run: npm run db:schema-parity -- --require",
          "run: npx tsx scripts/db/run-migrations.ts",
        ),
      ],
      [
        blob,
        replaceOnce(
          parity,
          "          POSTGRES_URL_PROD: ${{ secrets.POSTGRES_URL_PROD }}\n",
          '          POSTGRES_URL_PROD: ${{ secrets.POSTGRES_URL_PROD }}\n          DB_ALLOW_PROD_LIKE_WRITE: "1"\n',
        ),
      ],
      [
        blob,
        replaceOnce(
          parity,
          "          exit 1\n\n  db-schema-parity-scheduled:",
          "          exit 0\n\n  db-schema-parity-scheduled:",
        ),
      ],
    ];
    for (const [blobCandidate, parityCandidate] of weakened) {
      expect(
        evaluateSecretWorkflowDispatches(blobCandidate, parityCandidate).length,
      ).toBeGreaterThan(0);
    }
  });

  it("runs write-capable Dependabot automation only from trusted default-branch code", () => {
    const source = readFileSync(".github/workflows/dependabot-automerge.yml", "utf8");
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(source).toContain("pull_request_target:");
    expect(source).toContain("workflow_run:");
    expect(source).toContain("workflows: [CI]");
    // Bara Dependabot-grenars CI-körningar startar controllern (kostnad);
    // grenfiltret kräver Dependabots standardgrennamn.
    expect(source).toContain("startsWith(github.event.workflow_run.head_branch, 'dependabot/')");
    expect(readFileSync(".github/dependabot.yml", "utf8")).not.toContain("pull-request-branch-name");
    expect(source).toContain("queue: max");
    expect(source).toContain("cancel-in-progress: false");
    expect(source).not.toMatch(/^  pull_request:\s*$/mu);
    expect(evaluateWorkflowCheckouts(source, { trustedDefaultBranch: true })).toEqual([]);
    expect(source).toContain("auto_merge_enabled");
    expect(source).toContain("node scripts/ci/dependabot-automerge.mjs");
    expect(source).toContain("secrets.DEPENDABOT_AUTOMERGE_TOKEN");
    expect(source).not.toContain("secrets.GITHUB_TOKEN");
    expect(source).toContain("DEPENDABOT_AUTOMERGE_TOKEN saknas; controllern skriver inget");
    expect(source).toContain("github.event.action == 'synchronize'");
    expect(source).toContain("github.actor != 'dependabot[bot]'");
    expect(source).toContain("pr.head.sha === expectedHead");
    expect(source).toContain('"$current_base" != "$BASE_SHA"');
    expect(source.indexOf("Disarm previous request before validating a new head"))
      .toBeLessThan(source.indexOf("Validate patch contents without executing PR code"));
    expect(source).toContain('gh pr merge "$PR_URL" --auto --merge --match-head-commit "$HEAD_SHA"');
    // buggranskning=success sätts bara i grenen som redan armerar auto-merge.
    const statusPost = source.indexOf('"repos/$REPO/statuses/$HEAD_SHA"');
    expect(statusPost).toBeGreaterThan(source.indexOf('if [ "$ELIGIBLE" = "true" ]'));
    expect(statusPost).toBeLessThan(source.indexOf('gh pr merge "$PR_URL" --auto --merge'));
    expect(source.match(/statuses\//gu)).toHaveLength(1);
    expect(source).toContain("-f state=success -f context=buggranskning");
    expect(source).not.toContain("statuses: write");
    expect(source).not.toContain("--squash");
    expect(source).toContain('gh pr merge "$PR_URL" --disable-auto');
    expect(ci).toContain("  push:\n    branches: [master, preview]");
    expect(source).toContain("github.event.pull_request.user.login == 'dependabot[bot]'");
    expect(source).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(source).toContain("if: always()");
    expect(source).toContain("steps.auth.outputs.available == 'true'");
    expect(source).toContain("steps.validate.outcome == 'success'");
    expect(source).not.toContain("gh label create");
    expect(source).not.toContain("gh pr edit");
    expect(readFileSync(".github/CODEOWNERS", "utf8")).toContain(
      "/config/control-plane/schema-registry.json @Jakeminator123",
    );
  });

  it("selects only the current open same-repository Dependabot PR for workflow_run", async () => {
    const yaml = createRequire(import.meta.url)("js-yaml") as { load: (source: string) => unknown };
    const document = yaml.load(readFileSync(".github/workflows/dependabot-automerge.yml", "utf8")) as {
      jobs: { classify: { steps: Array<{ id?: string; with?: { script?: string } }> } };
    };
    const script = document.jobs.classify.steps.find((step) => step.id === "pr")!.with!.script!;
    const runSelector = new Function("context", "github", "core", `return (async () => { ${script} })()`);
    const head = "a".repeat(40);
    const valid = {
      number: 42, state: "open", user: { login: "dependabot[bot]" },
      base: { ref: "preview", sha: "b".repeat(40) },
      head: { sha: head, repo: { full_name: "Jakeminator123/sajtmaskin" } },
      html_url: "https://github.com/Jakeminator123/sajtmaskin/pull/42", draft: false,
    };
    const select = async (pr: typeof valid, candidates = [pr]) => {
      const outputs: Record<string, unknown> = {};
      await runSelector(
        { repo: { owner: "Jakeminator123", repo: "sajtmaskin" }, payload: { workflow_run: { head_sha: head } } },
        { rest: {
          repos: { listPullRequestsAssociatedWithCommit: async () => ({ data: candidates }) },
          pulls: { get: async () => ({ data: pr }) },
        } },
        { setOutput: (key: string, value: unknown) => { outputs[key] = value; } },
      );
      return outputs;
    };
    expect(await select(valid)).toMatchObject({ number: 42, head, base: valid.base.sha });
    for (const pr of [
      { ...valid, state: "closed" },
      { ...valid, user: { login: "someone" } },
      { ...valid, base: { ...valid.base, ref: "master" } },
      { ...valid, head: { ...valid.head, sha: "c".repeat(40) } },
      { ...valid, head: { ...valid.head, repo: { full_name: "fork/sajtmaskin" } } },
    ]) expect(await select(pr)).toEqual({});
    expect(await select(valid, [])).toEqual({});
    expect(await select(valid, [valid, valid])).toEqual({});
  });

  it.each([
    ["block.yml", "on: pull_request\npermissions: write-all\njobs: {}\n"],
    ["block.yml", "on: [push, pull_request]\npermissions:\n  checks: write\njobs: {}\n"],
    ["block.yml", "on:\n  pull_request: {}\npermissions: { checks: write }\njobs: {}\n"],
    ["block.yml", "on:\n  'pull_request':\npermissions:\n  checks: 'write'\njobs: {}\n"],
    ["block.yml", "on:\n  pull_request:\npermissions:\n  checks: write # granted\njobs: {}\n"],
    ["block.yml", "on:\n    pull_request:\npermissions: write-all\njobs: {}\n"],
    ["block.yml", "on:\n  pull_request:\njobs: {}\n"],
    [
      "block.yml",
      "on: [pull_request]\npermissions: { contents: read }\njobs:\n  unsafe:\n    permissions: { issues: 'write' }\n",
    ],
  ])("parses every PR-head trigger/permission form fail-closed: %s", (name, source) => {
    expect(evaluatePrHeadWorkflowPermissions([{ name, source }]).length).toBeGreaterThan(0);
  });

  it("forbids checks: write anywhere because CI receipts trust scope annotations", () => {
    for (const source of [
      "on: push\npermissions: { checks: write }\njobs: {}\n",
      "on: schedule\npermissions: write-all\njobs: {}\n",
      "on: push\npermissions: {}\njobs:\n  x:\n    permissions: { checks: 'write' }\n",
    ]) expect(evaluateCheckWriteGrants([{ name: "x.yml", source }]).length).toBeGreaterThan(0);
    expect(evaluateCheckWriteGrants([
      { name: "ok.yml", source: "on: push\npermissions: { checks: read, contents: write }\njobs: {}\n" },
    ])).toEqual([]);
  });

  it("allows an explicit read-only pull_request workflow and ignores comments", () => {
    const source = [
      "on: [pull_request]",
      "permissions: { contents: read } # issues: write is only a comment",
      "jobs:",
      "  safe:",
      "    runs-on: ubuntu-latest",
      "    steps: []",
      "",
    ].join("\n");
    expect(evaluatePrHeadWorkflowPermissions([{ name: "safe.yml", source }])).toEqual([]);
  });

  it.each([
    ["other.yml", "on: push\njobs:\n  quality:\n    name: harmless\n    runs-on: ubuntu-latest\n"],
    [
      "other.yml",
      "on: push\njobs:\n  dossier-acceptance:\n    name: harmless\n    runs-on: ubuntu-latest\n",
    ],
    ["other.yml", "on: push\njobs:\n  fake:\n    name: build\n    runs-on: ubuntu-latest\n"],
    [
      "other.yml",
      "on: push\njobs:\n  fake:\n    name: dossier-acceptance\n    runs-on: ubuntu-latest\n",
    ],
    [
      "other.yml",
      "on: push\njobs:\n  fake:\n    name: trusted-pr-ai-review\n    runs-on: ubuntu-latest\n",
    ],
    [
      "other.yml",
      "on: pull_request\njobs:\n  fake:\n    name: ${{ matrix.check }}\n    runs-on: ubuntu-latest\n",
    ],
  ])("reserves canonical check and review identities: %s", (name, source) => {
    expect(evaluateReservedWorkflowCheckNames([{ name, source }]).length).toBeGreaterThan(0);
  });

  it("allows every core context exactly once only in its owning workflow", () => {
    const ci = [
      "on: pull_request",
      "permissions: { contents: read }",
      "jobs:",
      "  quality: { runs-on: ubuntu-latest, steps: [] }",
      "  build: { runs-on: ubuntu-latest, steps: [] }",
      "  backoffice-tests: { runs-on: ubuntu-latest, steps: [] }",
      "  schema-drift: { runs-on: ubuntu-latest, steps: [] }",
      "",
    ].join("\n");
    const dossierAcceptance = [
      "on: pull_request",
      "permissions: { contents: read }",
      "jobs:",
      "  dossier-acceptance: { runs-on: ubuntu-latest, steps: [] }",
      "  dossier-acceptance-master: { runs-on: ubuntu-latest, steps: [] }",
      "",
    ].join("\n");
    expect(
      evaluateReservedWorkflowCheckNames([
        { name: "ci.yml", source: ci },
        { name: "dossier-acceptance.yml", source: dossierAcceptance },
      ]),
    ).toEqual([]);
  });

  it("keeps the local dossier classifier free of unused Actions/API credentials", () => {
    const source = readFileSync(".github/workflows/dossier-acceptance.yml", "utf8");
    expect(evaluateDossierAcceptanceWorkflow(source)).toEqual([]);
    for (const changed of [
      source.replace("  scope:\n", "  scope:\n    permissions:\n      contents: read\n      actions: read\n"),
      source.replace("  scope:\n", "  scope:\n    env:\n      GH_TOKEN: ${{ github.token }}\n"),
      source.replace("          SAJTMASKIN_PR_BASE_REF:", "          GITHUB_TOKEN: ${{ github.token }}\n          SAJTMASKIN_PR_BASE_REF:"),
    ]) {
      expect(changed).not.toBe(source);
      expect(evaluateDossierAcceptanceWorkflow(changed).length).toBeGreaterThan(0);
    }
  });

  it("rejects a path-filtered dossier-acceptance pull_request trigger", () => {
    const source = readFileSync(".github/workflows/dossier-acceptance.yml", "utf8");
    expect(evaluateDossierAcceptanceWorkflow(source)).toEqual([]);
    expect(
      evaluateDossierAcceptanceWorkflow(
        source.replace(
          "    types: [opened, synchronize, reopened, ready_for_review, labeled]\n",
          '    paths: ["data/dossiers/**"]\n',
        ),
      ).length,
    ).toBeGreaterThan(0);
  });

  it.each([
    [", ready_for_review, labeled]", ", labeled]"],
    [", labeled]", "]"],
    ["SAJTMASKIN_PR_BASE_REF:", "UNUSED_BASE_REF:"],
    ["SAJTMASKIN_PR_LABELS:", "UNUSED_LABELS:"],
    ["ACCEPTANCE_REQUIRE_FULL:", "UNUSED_FULL_REQUIREMENT:"],
    ["BASE_REF: ${{ github.event.pull_request.base.ref }}", "BASE_REF: preview"],
    ["MATRIX_MODE: ${{ needs.scope.outputs.matrix_mode }}", "MATRIX_MODE: full"],
  ])("rejects a promotion gate with weakened wiring %s", (from, to) => {
    const source = readFileSync(".github/workflows/dossier-acceptance.yml", "utf8");
    expect(source).toContain(from);
    expect(evaluateDossierAcceptanceWorkflow(source.replaceAll(from, to)).length).toBeGreaterThan(0);
  });

  it("allows only the closed master check name in its sole owner", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const dossier = readFileSync(".github/workflows/dossier-acceptance.yml", "utf8");
    const check = (source: string, name = "dossier-acceptance.yml") => evaluateReservedWorkflowCheckNames([
      { name: "ci.yml", source: ci }, { name, source },
    ]);
    expect(check(dossier)).toEqual([]);
    expect(check(dossier, "other.yml").length).toBeGreaterThan(0);
    for (const changed of [
      dossier.replace("dossier-master-not-applicable", "quality"),
      dossier.replaceAll("github.event.pull_request.base.ref == 'master'", "true"),
      dossier.replace("name: dossier-acceptance", "name: ${{ github.event_name }}"),
    ]) {
      expect(changed).not.toBe(dossier);
      expect(check(changed).length).toBeGreaterThan(0);
    }
  });

  it("rejects metadata-triggered suites, conditional scope and unsafe concurrency", () => {
    const source = readFileSync(".github/workflows/dossier-acceptance.yml", "utf8");
    for (const changed of [
      source.replace("labeled]", "labeled, edited]"),
      source.replace("labeled]", "labeled, unlabeled]"),
      source.replace("github.event.pull_request.number || github.run_id", "github.run_id"),
      source.replace("  cancel-in-progress: ${{ github.event_name == 'pull_request' }}", "  cancel-in-progress: true"),
      source.replace("  scope:\n", "  scope:\n    if: false\n"),
      source.replace("name: dossier-acceptance", "name: missing-acceptance"),
    ]) {
      expect(changed).not.toBe(source);
      expect(evaluateDossierAcceptanceWorkflow(changed).length).toBeGreaterThan(0);
    }
  });

  it("keeps an independent security floor below the editable policy", () => {
    const policy = loadWorkflowInputs().policy;
    expect(evaluatePolicyFloors(policy)).toEqual([]);
    expect(policy.ownerReviewPathPrefixes).toContain("scripts/workflow/check-contract.mjs");
    expect(policy.ownerReviewPathPrefixes).toContain(".cursor/rules/pr-merge.mdc");
    expect(evaluatePolicyFloors({
      ...structuredClone(policy),
      ownerReviewPathPrefixes: policy.ownerReviewPathPrefixes.filter(
        (candidate: string) => candidate !== ".cursor/rules/pr-merge.mdc",
      ),
    })).toContain("ownerReviewPathPrefixes security floor missing: .cursor/rules/pr-merge.mdc");
    expect(policy.ownerReviewPathPrefixes).toContain("scripts/workflow/required-check-owners.mjs");
    expect(
      evaluatePolicyFloors({
        ...structuredClone(policy),
        ownerReviewPathPrefixes: policy.ownerReviewPathPrefixes.filter(
          (candidate: string) => candidate !== "scripts/workflow/check-contract.mjs",
        ),
      }),
    ).toContain(
      "ownerReviewPathPrefixes security floor missing: scripts/workflow/check-contract.mjs",
    );
    expect(
      evaluatePolicyFloors({
        ...structuredClone(policy),
        ownerReviewPathPrefixes: policy.ownerReviewPathPrefixes.filter(
          (candidate: string) => candidate !== "scripts/workflow/required-check-owners.mjs",
        ),
      }),
    ).toContain(
      "ownerReviewPathPrefixes security floor missing: scripts/workflow/required-check-owners.mjs",
    );

    const weakened = [
      ...["check:bug-backlog", "canvas:check"].map((removed) => ({
        ...structuredClone(policy),
        verificationProfiles: {
          ...structuredClone(policy.verificationProfiles),
          bugBacklog: policy.verificationProfiles.bugBacklog.filter(
            (command: string) => command !== removed,
          ),
        },
      })),
      ...["BUG-SWARM-BACKLOG.md", "docs/canvases/**"].map((removed) => ({
        ...structuredClone(policy),
        pathGroups: {
          ...structuredClone(policy.pathGroups),
          bugBacklog: policy.pathGroups.bugBacklog.filter((path: string) => path !== removed),
        },
      })),
      { ...structuredClone(policy), requiredChecks: ["quality"] },
      {
        ...structuredClone(policy),
        requiredCheckOwners: { quality: "ci.yml" },
      },
      {
        ...structuredClone(policy),
        requiredCheckOwners: {
          ...policy.requiredCheckOwners,
          "dossier-acceptance": "ci.yml",
        },
      },
      ...policy.ownerReviewPathPrefixes.map((prefix: string) => ({
        ...structuredClone(policy),
        ownerReviewPathPrefixes: policy.ownerReviewPathPrefixes.filter(
          (candidate: string) => candidate !== prefix,
        ),
      })),
      {
        ...structuredClone(policy),
        review: {
          ...structuredClone(policy.review),
          requiredCheckWorkflow: { path: ".github/workflows/fake.yml", event: "pull_request" },
        },
      },
      {
        ...structuredClone(policy),
        verificationProfiles: { ...structuredClone(policy.verificationProfiles), runtime: [] },
      },
      {
        ...structuredClone(policy),
        verificationProfiles: {
          ...structuredClone(policy.verificationProfiles),
          runtime: policy.verificationProfiles.runtime.filter(
            (command: string) => command !== "lint",
          ),
        },
      },
      {
        ...structuredClone(policy),
        verificationProfiles: { ...structuredClone(policy.verificationProfiles), full: ["lint"] },
      },
      {
        ...structuredClone(policy),
        protectedPaths: policy.protectedPaths.filter((path: string) => path !== ".github/**"),
      },
      {
        ...structuredClone(policy),
        protectedPaths: policy.protectedPaths.filter((path: string) => path !== "drizzle/**"),
      },
      {
        ...structuredClone(policy),
        branchPrefixExemptActors: ["dependabot[bot]", "octocat"],
      },
      {
        ...structuredClone(policy),
        review: {
          ...structuredClone(policy.review),
          qualifyingCheckPatterns: ["gitguardian"],
        },
      },
      {
        ...structuredClone(policy),
        review: {
          ...structuredClone(policy.review),
          securityVetoCheckPatterns: ["other-scanner"],
        },
      },
      {
        ...structuredClone(policy),
        review: {
          ...structuredClone(policy.review),
          deploymentCheckNames: ["Preview Deploy"],
        },
      },
      {
        ...structuredClone(policy),
        immutableRemoteBranchPatterns: ["rescue/*"],
      },
      {
        ...structuredClone(policy),
        pathGroups: Object.fromEntries(
          Object.keys(policy.pathGroups).map((group) => [
            group,
            group === "docs" ? ["**"] : ["__never__/**"],
          ]),
        ),
      },
    ];
    for (const candidate of weakened) {
      expect(evaluatePolicyFloors(candidate).length).toBeGreaterThan(0);
    }
  });

  it("does not let a retired SM id become reusable by editing only the backlog validator", () => {
    const source = readFileSync("scripts/dev/check-bug-backlog.mjs", "utf8");
    expect(evaluateRetiredBugIdFloor(source)).toEqual([]);
    expect(evaluateRetiredBugIdFloor(source.replace('  "SM-002",\n', ""))).toEqual([
      expect.stringContaining("historical SM ids must never become reusable"),
    ]);
    // An id retired when the backlog was cut to proven bugs (2026-12-12).
    expect(evaluateRetiredBugIdFloor(source.replace('  "SM-080",\n', ""))).toEqual([
      expect.stringContaining("historical SM ids must never become reusable"),
    ]);
    // A deliberate choice moved to the owner's questions (decided the same day as F30).
    expect(evaluateRetiredBugIdFloor(source.replace('  "SM-172",\n', ""))).toEqual([
      expect.stringContaining("historical SM ids must never become reusable"),
    ]);
    // Fixed by #2202.
    expect(evaluateRetiredBugIdFloor(source.replace('  "SM-174",\n', ""))).toEqual([
      expect.stringContaining("historical SM ids must never become reusable"),
    ]);
    // The project cap before the brief.
    expect(evaluateRetiredBugIdFloor(source.replace('  "SM-156",\n', ""))).toEqual([
      expect.stringContaining("historical SM ids must never become reusable"),
    ]);
    // Byggval over login.
    expect(evaluateRetiredBugIdFloor(source.replace('  "SM-144",\n', ""))).toEqual([
      expect.stringContaining("historical SM ids must never become reusable"),
    ]);
    // The last id in the ledger (a version the quality gate finally stopped costs 0).
    expect(evaluateRetiredBugIdFloor(source.replace('  "SM-177",\n', ""))).toEqual([
      expect.stringContaining("historical SM ids must never become reusable"),
    ]);
  });
});


describe("master-specific required check ownership", () => {
  it("resolves master ownership without adding it to the common Preview floor", () => {
    expect(MASTER_ONLY_REQUIRED_CHECK_OWNERS).toEqual({ "dossier-acceptance-master": "dossier-acceptance.yml" });
    expect(REQUIRED_CHECK_OWNERS).not.toHaveProperty("dossier-acceptance-master");
    expect(loadWorkflowInputs().policy.requiredChecks).not.toContain("dossier-acceptance-master");
    expect(requiredCheckOwnerSpec("dossier-acceptance-master")).toEqual({
      path: ".github/workflows/dossier-acceptance.yml", file: "dossier-acceptance.yml", event: "pull_request",
    });
  });
  it("reserves the master identity against another workflow or dynamic alias", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const source = readFileSync(".github/workflows/dossier-acceptance.yml", "utf8");
    const others = [{ name: "ci.yml", source: ci }, { name: "dossier-acceptance.yml", source }];
    expect(evaluateReservedWorkflowCheckNames(others)).toEqual([]);
    for (const name of ["dossier-acceptance-master", "${{ matrix.check }}"]) {
      expect(evaluateReservedWorkflowCheckNames([...others, { name: "other.yml", source: "jobs:\n  fake:\n    name: " + name + "\n" }])
        .some((error: string) => /canonical CI identity|dynamic check name/u.test(error))).toBe(true);
    }
    for (const changed of [
      source.replace("dossier-master-not-applicable", "dossier-acceptance-master"),
      source.replace("\n  dossier-acceptance-master:\n", "\n  fake-master:\n"),
      source + "\n  fake-green-master:\n    name: dossier-acceptance-master\n    if: false\n    runs-on: ubuntu-latest\n    steps: []\n",
    ]) {
      expect(evaluateReservedWorkflowCheckNames([{ name: "ci.yml", source: ci }, { name: "dossier-acceptance.yml", source: changed }]).length).toBeGreaterThan(0);
    }
  });
  it("rejects master skip/identity shortcuts and missing direct receipts", () => {
    const source = readFileSync(".github/workflows/dossier-acceptance.yml", "utf8");
    for (const [from, to] of [
      ["always() &&", "!cancelled() &&"],
      ["dossier-master-not-applicable", "dossier-acceptance-master"],
      ["ACCEPTANCE_RESULT: ${{ needs.dossier-acceptance.result }}", "ACCEPTANCE_RESULT: success"],
      ["RUN_MATRIX: ${{ needs.scope.outputs.run_matrix }}", "RUN_MATRIX: true"],
      ["run: node scripts/dossiers/check-master-acceptance.mjs", "run: echo green"],
      ["timeout-minutes: 2", "timeout-minutes: 20"],
    ]) {
      expect(source).toContain(from);
      expect(evaluateDossierAcceptanceWorkflow(source.replaceAll(from, to)).length).toBeGreaterThan(0);
    }
  });
});
