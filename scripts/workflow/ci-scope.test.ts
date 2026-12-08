import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { collectImpact, loadWorkflowInputs } from "./path-impact.mjs";
import {
  changedFilesForEvent,
  decideCiScope,
  HEAVY_CI_LABEL,
  isScratchPath,
  parseCiLabels,
  resolveCiScope,
} from "./ci-scope.mjs";

const inputs = loadWorkflowInputs();

function decide(
  changedFiles: string[],
  options: {
    eventName?: string;
    ref?: string;
    baseRef?: string;
    labels?: string[];
  } = {},
) {
  const { eventName = "pull_request", ref = "", baseRef = "", labels = [] } = options;
  const impact = collectImpact({ ...inputs, changedFiles });
  return decideCiScope({ eventName, ref, baseRef, impact, labels });
}

const heavyLabel = { labels: [HEAVY_CI_LABEL] };
const previewPush = { eventName: "push", ref: "refs/heads/preview" };

describe("CI scope decision", () => {
  it("keeps an unproven preview push on the standard profile without any diff shortcut", () => {
    expect(resolveCiScope({
      eventName: "push", ref: "refs/heads/preview",
      baseSha: "a".repeat(40), headSha: "b".repeat(40), inputs,
      gitCommand: (() => ({ status: 0, stdout: "M\0README.md\0" })) as never,
    })).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      runPreviewHost: true,
      reason: "unverified-push-baseline",
    });
  });

  it("runs only contract checks for an exclusive ordinary docs diff", () => {
    const result = decide(["README.md", "docs/example-guide.md"]);

    expect(result).toMatchObject({
      runHeavy: false,
      safeDocsOnly: true,
      highRisk: false,
      runPreviewHost: false,
      reason: "safe-docs-only",
    });
  });

  it("never runs the heavy suite for a docs-only diff, even with the label", () => {
    expect(decide(["README.md", "docs/example-guide.md"], heavyLabel)).toMatchObject({
      runHeavy: false,
      safeDocsOnly: true,
      reason: "safe-docs-only",
    });
  });

  it("does not allow an unmapped docs text asset into the Markdown-only docs lane", () => {
    const result = decide(["docs/unmapped-runtime-prompt.txt"]);

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-standard" });
    expect(result.safeDocsBlockers).toContain("outside-safe-docs-allowlist");
    expect(decide(["docs/unmapped-runtime-prompt.txt"], heavyLabel)).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
      reason: "ci-tung-label",
    });
  });

  it.each([
    [
      "config/prompt-core/00-core-contract.md",
      ["outside-safe-docs-allowlist", "non-docs-group:runtime", "backoffice-page"],
    ],
    [
      "data/dossiers/hard/openai-chat/instructions.md",
      ["outside-safe-docs-allowlist", "backoffice-page", "extra-command:backoffice:test"],
    ],
    ["docs/architecture/glossary.md", ["backoffice-page", "extra-command:backoffice:test"]],
  ])("does not let the global docs glob hide extra impact for %s", (path, blockers) => {
    const result = decide([path]);

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-standard" });
    expect(result.safeDocsBlockers).toEqual(expect.arrayContaining(blockers));
  });

  it("keeps a documentation source rendered by a Backoffice page out of the docs lane", () => {
    const result = decide(["docs/architecture/quality-gate-flow.md"]);

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-standard" });
    expect(result.safeDocsBlockers).toEqual(
      expect.arrayContaining(["backoffice-page", "extra-command:backoffice:test"]),
    );
    expect(decide(["docs/architecture/quality-gate-flow.md"], heavyLabel)).toMatchObject({ runHeavy: true });
  });

  it("blocks an allowlisted docs path that also belongs to a runtime group", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    impact.groups.runtime = ["docs/example-guide.md"];

    const result = decideCiScope({ eventName: "pull_request", impact });

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-standard" });
    expect(result.safeDocsBlockers).toContain("non-docs-group:runtime");
  });

  it("blocks an allowlisted docs path with a Backoffice consumer", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    impact.backofficePages = ["Synthetic consumer"];

    const result = decideCiScope({ eventName: "pull_request", impact });

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-standard" });
    expect(result.safeDocsBlockers).toContain("backoffice-page");
  });

  it("requires the exact docs-lane command set for allowlisted docs", () => {
    const withExtra = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    withExtra.commands.push("test:ci");
    const withMissing = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    withMissing.commands = withMissing.commands.filter((command) => command !== "docs:test");

    expect(
      decideCiScope({ eventName: "pull_request", impact: withExtra }).safeDocsBlockers,
    ).toContain("extra-command:test:ci");
    expect(
      decideCiScope({ eventName: "pull_request", impact: withMissing }).safeDocsBlockers,
    ).toContain("missing-light-command:docs:test");
  });

  it("blocks authorities and manual validators from the docs shortcut", () => {
    const withAuthority = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    withAuthority.authorities = [
      {
        id: "synthetic",
        sourceOfTruth: "docs/example-guide.md",
        validator: "docs:test",
        ciStatus: "hard",
        runtimeStatus: "wired",
        backofficeSurface: null,
      },
    ];
    const withManual = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    withManual.manualValidators = ["synthetic:manual"];

    expect(decideCiScope({ eventName: "pull_request", impact: withAuthority })).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      highRisk: true,
      reason: "pr-standard",
    });
    expect(decideCiScope({
      eventName: "pull_request",
      labels: [HEAVY_CI_LABEL],
      impact: withAuthority,
    })).toMatchObject({
      runHeavy: true,
      highRisk: true,
      reason: "ci-tung-label",
    });
    expect(
      decideCiScope({ eventName: "pull_request", impact: withManual }).safeDocsBlockers,
    ).toContain("manual-validator");
  });

  it("keeps overlapping runtime Markdown out of the docs lane even if editable docs policy matches all", () => {
    const policy = structuredClone(inputs.policy);
    policy.pathGroups.docs = ["**"];

    for (const path of [
      "config/prompt-core/00-core-contract.md",
      "data/dossiers/hard/openai-chat/instructions.md",
    ]) {
      const impact = collectImpact({ ...inputs, policy, changedFiles: [path] });
      expect(decideCiScope({ eventName: "pull_request", impact }), path).toMatchObject({
        runHeavy: false,
        safeDocsOnly: false,
        reason: "pr-standard",
      });
      expect(
        decideCiScope({ eventName: "pull_request", labels: [HEAVY_CI_LABEL], impact }),
        path,
      ).toMatchObject({ runHeavy: true, safeDocsOnly: false });
    }
  });

  it.each([
    "docs/schemas/strict/new.schema.json",
    "docs/decisions/security-boundary.md",
    "AGENTS.md",
    ".github/workflows/ci.yml",
    "scripts/db/run-migrations.ts",
    "package-lock.json",
    "new-zone/value.custom",
    "config/ai_models/pricing.json",
  ])("reports high-risk %s but runs heavy only with the label", (path) => {
    const result = decide([path]);

    expect(result).toMatchObject({ runHeavy: false, highRisk: true, safeDocsOnly: false, reason: "pr-standard" });
    expect(result.highRiskReasons.length).toBeGreaterThan(0);
    expect(decide([path], heavyLabel)).toMatchObject({ runHeavy: true, highRisk: true, reason: "ci-tung-label" });
  });

  it("keeps an unknown repository area fail-closed for classification and preview-host", () => {
    const result = decide(["new-zone/value.custom"]);

    expect(result).toMatchObject({
      runHeavy: false,
      highRisk: true,
      runPreviewHost: true,
      reason: "pr-standard",
    });
    expect(result.highRiskReasons).toContain("unclassified");
  });

  it.each(["preview-host/server.mjs", ".github/workflows/ci.yml", ".node-version"])(
    "runs preview-host guards for direct or shared owner %s",
    (path) => {
      expect(decide([path]).runPreviewHost).toBe(true);
    },
  );

  it("keeps classified ownerless runtime on the standard profile", () => {
    const impact = collectImpact({
      ...inputs,
      changedFiles: ["src/components/ExampleCard.tsx"],
    });
    expect(impact.unmappedRuntimeFiles).toEqual(["src/components/ExampleCard.tsx"]);

    const result = decideCiScope({ eventName: "pull_request", impact });

    expect(result).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      highRisk: false,
      reason: "pr-standard",
    });
    expect(result.files).toEqual(["src/components/ExampleCard.tsx"]);
  });

  it.each([
    [
      "config/ai_models/41-tier3-stub-placeholders.env.txt",
      "generated-site-tier3-stub-placeholders",
    ],
    ["config/ai_models/pricing.json", "ai-model-pricing"],
  ])("reports the hard authority behind %s without forcing heavy CI", (path, id) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });

    expect(impact.authorities).toContainEqual(
      expect.objectContaining({ id, sourceOfTruth: path, ciStatus: "hard" }),
    );
    expect(decideCiScope({ eventName: "pull_request", impact })).toMatchObject({
      runHeavy: false,
      highRisk: true,
      reason: "pr-standard",
      highRiskReasons: ["hard-authority"],
    });
    expect(decideCiScope({ eventName: "pull_request", labels: [HEAVY_CI_LABEL], impact })).toMatchObject({
      runHeavy: true,
      highRisk: true,
      reason: "ci-tung-label",
    });

    const policyRegistry = structuredClone(inputs.policyRegistry);
    const registryOwner = policyRegistry.entries.find((entry: { id: string }) => entry.id === id);
    expect(registryOwner).toBeDefined();
    registryOwner.ciStatus = "none";
    const nonBlockingImpact = collectImpact({
      ...inputs,
      policyRegistry,
      changedFiles: [path],
    });

    expect(nonBlockingImpact.authorities).toContainEqual(
      expect.objectContaining({ id, sourceOfTruth: path, ciStatus: "none" }),
    );
    expect(decideCiScope({ eventName: "pull_request", impact: nonBlockingImpact })).toMatchObject({
      runHeavy: false,
      highRisk: false,
      reason: "pr-standard",
    });
  });

  it("runs heavy CI only for the ci-tung label, not other or retired labels", () => {
    const path = "src/lib/hooks/chat/useAutoFix.ts";
    expect(decide([path], heavyLabel)).toMatchObject({ runHeavy: true, reason: "ci-tung-label" });
    for (const labels of [[], ["needs-review"], ["run-full-ci"], ["dependencies"], ["CI-TUNG"]]) {
      expect(decide([path], { labels }), JSON.stringify(labels)).toMatchObject({
        runHeavy: false,
        reason: "pr-standard",
      });
    }
  });

  it("ignores the draft state, ready_for_review and the PR author: only the label decides", () => {
    const decision = decideCiScope({
      eventName: "pull_request",
      impact: collectImpact({ ...inputs, changedFiles: ["package-lock.json"] }),
      // Retired inputs must not change the decision if a caller still passes them.
      ...({ eventAction: "ready_for_review", isDraft: false, prUser: "dependabot[bot]" } as Record<string, unknown>),
    });
    expect(decision).toMatchObject({ runHeavy: false, highRisk: true, reason: "pr-standard" });
  });

  describe("slask-only diffs", () => {
    it.each(["slask/notes.md", "slask/try.ts"])("treats %s as scratch", (path) => {
      expect(isScratchPath(path)).toBe(true);
    });

    it.each(["slaskig/file.ts", "src/slask/file.ts", "docs/slask.md", ""])("does not treat %s as scratch", (path) => {
      expect(isScratchPath(path)).toBe(false);
    });

    it("never runs the heavy suite or preview-host for a slask-only diff, even with the label", () => {
      for (const options of [{}, heavyLabel, previewPush]) {
        expect(decide(["slask/a.ts", "slask/b/notes.md"], options), JSON.stringify(options)).toMatchObject({
          runHeavy: false,
          safeDocsOnly: false,
          runPreviewHost: false,
          reason: "slask-only",
        });
      }
    });

    it("loses the exemption as soon as anything outside slask changes", () => {
      expect(decide(["slask/a.ts", "src/components/ExampleCard.tsx"], heavyLabel)).toMatchObject({
        runHeavy: true,
        reason: "ci-tung-label",
      });
      expect(decide(["slask/a.ts", "README.md"])).toMatchObject({
        runHeavy: false,
        safeDocsOnly: false,
        reason: "pr-standard",
      });
    });

    it("keeps master pushes and promote PRs heavy for slask", () => {
      expect(decide(["slask/a.ts"], { eventName: "push", ref: "refs/heads/master" }).runHeavy).toBe(true);
      expect(decide(["slask/a.ts"], { baseRef: "master" }).runHeavy).toBe(true);
    });
  });

  it("parses GitHub label JSON from the workflow payload", () => {
    expect(parseCiLabels(`["${HEAVY_CI_LABEL}","needs-review"]`)).toEqual([HEAVY_CI_LABEL, "needs-review"]);
    expect(parseCiLabels([{ name: HEAVY_CI_LABEL }, { name: HEAVY_CI_LABEL }])).toEqual([HEAVY_CI_LABEL]);
    expect(parseCiLabels("not-json")).toEqual([]);
  });

  it("gives an empty PR diff no shortcut: standard, or heavy with the label", () => {
    const result = decide([]);

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, highRisk: true, runPreviewHost: true });
    expect(result.highRiskReasons).toContain("empty-diff");
    expect(decide([], heavyLabel)).toMatchObject({ runHeavy: true, reason: "ci-tung-label" });
  });

  it("runs full CI for master pushes, dispatch, the schedule and unknown events", () => {
    for (const eventName of ["push", "workflow_dispatch", "schedule", "unknown-event"]) {
      expect(decide(["README.md"], { eventName }), eventName).toMatchObject({
        runHeavy: true,
        safeDocsOnly: false,
        reason: `trusted-${eventName}-full`,
      });
    }
  });

  it("runs the standard profile on proven preview pushes, docs lane only for proven docs", () => {
    expect(decide(["README.md"], previewPush)).toMatchObject({
      runHeavy: false,
      safeDocsOnly: true,
      runPreviewHost: false,
    });
    for (const path of [
      "src/components/ExampleCard.tsx",
      ".github/workflows/ci.yml",
      "unknown/file.xyz",
    ]) {
      expect(decide([path], previewPush), path).toMatchObject({
        runHeavy: false,
        safeDocsOnly: false,
        reason: "preview-push-standard",
      });
    }
    expect(decide(["README.md", "src/components/ExampleCard.tsx"], previewPush)).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
    });
  });

  it("keeps Master pushes and Master-targeting PRs full even for docs", () => {
    expect(decide(["README.md"], { eventName: "push", ref: "refs/heads/master" })).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
      runPreviewHost: true,
    });
    expect(decide(["README.md"], { baseRef: "master" })).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
      runPreviewHost: true,
    });
    expect(resolveCiScope({ eventName: "pull_request", baseRef: "master", inputs })).toMatchObject({
      runHeavy: true,
      reason: "trusted-pull_request-full",
    });
  });

  it("classifies both rename sides on a proven preview push", () => {
    const result = resolveCiScope({
      eventName: "push",
      ref: "refs/heads/preview", baselineVerified: true,
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      inputs,
      gitCommand: (() => ({
        status: 0,
        stdout: "R100\0.github/workflows/ci.yml\0docs/ci.md\0",
      })) as never,
    });
    expect(result.files).toEqual([".github/workflows/ci.yml", "docs/ci.md"]);
    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, highRisk: true, runPreviewHost: true });
  });

  it("compares push tips with two dots, while PRs use the merge base", () => {
    for (const eventName of ["push", "pull_request"]) {
      const calls: string[][] = [];
      expect(
        changedFilesForEvent({
          eventName,
          baseSha: "a".repeat(40),
          headSha: "b".repeat(40),
          gitCommand: ((_cmd: string, args: string[]) => {
            calls.push(args);
            return { status: 0, stdout: args[0] === "diff" ? "M\0README.md\0" : "" };
          }) as never,
        }),
      ).toEqual(["README.md"]);
      expect(calls.at(-1)?.at(-1)).toBe(
        `${"a".repeat(40)}${eventName === "push" ? ".." : "..."}${"b".repeat(40)}`,
      );
      expect(calls.length).toBe(eventName === "push" ? 2 : 1);
    }
  });

  it.each(["", "0".repeat(40), "a".repeat(41)])(
    "disables every shortcut for an unprovable push base %s",
    (baseSha) => {
      expect(
        resolveCiScope({
          eventName: "push",
          ref: "refs/heads/preview", baselineVerified: true,
          baseSha,
          headSha: "b".repeat(40),
          inputs,
        }),
      ).toMatchObject({ runHeavy: false, safeDocsOnly: false, runPreviewHost: true, reason: "classification-error" });
    },
  );

  it("does not scope non-fast-forward pushes or failed Git discovery", () => {
    for (const status of [1, 128, null]) {
      expect(
        resolveCiScope({
          eventName: "push",
          ref: "refs/heads/preview", baselineVerified: true,
          baseSha: "a".repeat(40),
          headSha: "b".repeat(40),
          inputs,
          gitCommand: (() => ({ status, stdout: "M\0README.md\0" })) as never,
        }),
      ).toMatchObject({ runHeavy: false, safeDocsOnly: false, runPreviewHost: true, reason: "classification-error" });
    }
  });

  it("uses only the pushed delta with real Git history and rejects a backwards base", () => {
    const cwd = mkdtempSync(join(tmpdir(), "sajtmaskin-push-scope-"));
    const git = (...args: string[]) => execFileSync("git", [
      "-c", "user.name=Scope test", "-c", "user.email=scope@example.invalid",
      "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${join(cwd, "no-hooks")}`, ...args,
    ], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    try {
      git("init", "--quiet");
      writeFileSync(join(cwd, "runtime.custom"), "older runtime change");
      git("add", "runtime.custom");
      git("commit", "--quiet", "-m", "older unrelated change");
      const baseSha = git("rev-parse", "HEAD");
      writeFileSync(join(cwd, "README.md"), "new documentation");
      git("add", "README.md");
      git("commit", "--quiet", "-m", "docs push");
      const headSha = git("rev-parse", "HEAD");
      expect(resolveCiScope({
        eventName: "push", ref: "refs/heads/preview", baselineVerified: true, baseSha, headSha, cwd, inputs,
      })).toMatchObject({ files: ["README.md"], runHeavy: false, safeDocsOnly: true, classificationError: null });
      expect(resolveCiScope({
        eventName: "push", ref: "refs/heads/preview", baselineVerified: true, baseSha: headSha, headSha: baseSha, cwd, inputs,
      })).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "classification-error" });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("includes both sides of a rename before deciding scope", () => {
    const baseSha = "a".repeat(40);
    const headSha = "b".repeat(40);
    const result = resolveCiScope({
      eventName: "pull_request",
      baseSha,
      headSha,
      inputs,
      gitCommand: (() => ({
        status: 0,
        stdout: "R100\0.github/workflows/ci.yml\0docs/ci-history.md\0",
        stderr: "",
      })) as never,
    });

    expect(result.files).toEqual([".github/workflows/ci.yml", "docs/ci-history.md"]);
    expect(result).toMatchObject({ runHeavy: false, highRisk: true, reason: "pr-standard" });
  });

  it("disables every shortcut when changed-file discovery is malformed; only the label makes it heavy", () => {
    const malformed = (labels: string[]) => resolveCiScope({
      eventName: "pull_request",
      labels,
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      inputs,
      gitCommand: (() => ({
        status: 0,
        stdout: "R100\0docs/old.md\0",
        stderr: "",
      })) as never,
    });

    const result = malformed([]);
    expect(result).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      highRisk: true,
      runPreviewHost: true,
      reason: "classification-error",
    });
    expect(result.classificationError).toContain("missing its destination");
    expect(malformed([HEAVY_CI_LABEL])).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
      reason: "ci-tung-label:classification-error",
    });
  });
});
