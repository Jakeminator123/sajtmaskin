import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { collectImpact, loadWorkflowInputs } from "./path-impact.mjs";
import {
  changedFilesForEvent,
  decideCiScope,
  DEPENDABOT_LOGIN,
  FULL_CI_LABEL,
  parseCiLabels,
  resolveCiScope,
} from "./ci-scope.mjs";

const inputs = loadWorkflowInputs();

function decide(
  changedFiles: string[],
  options: {
    eventName?: string;
    eventAction?: string;
    isDraft?: boolean;
    ref?: string;
    baseRef?: string;
    labels?: string[];
    prUser?: string;
  } = {},
) {
  const {
    eventName = "pull_request",
    eventAction = "",
    isDraft = false,
    ref = "",
    baseRef = "",
    labels = [],
    prUser = "",
  } = options;
  const impact = collectImpact({ ...inputs, changedFiles });
  return decideCiScope({ eventName, eventAction, isDraft, ref, baseRef, impact, labels, prUser });
}

describe("CI scope decision", () => {
  it("does not green carried runtime failures without successful predecessor evidence", () => {
    expect(resolveCiScope({
      eventName: "push", ref: "refs/heads/preview",
      baseSha: "a".repeat(40), headSha: "b".repeat(40), inputs,
      gitCommand: (() => ({ status: 0, stdout: "M\0README.md\0" })) as never,
    })).toMatchObject({ runHeavy: true, runPreviewHost: true });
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

  it("does not allow an unmapped docs text asset into the Markdown-only light lane", () => {
    const result = decide(["docs/unmapped-runtime-prompt.txt"]);

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-light" });
    expect(result.safeDocsBlockers).toContain("outside-safe-docs-allowlist");
    expect(decide(["docs/unmapped-runtime-prompt.txt"], { eventAction: "ready_for_review" })).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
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

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-light" });
    expect(result.safeDocsBlockers).toEqual(expect.arrayContaining(blockers));
  });

  it("runs Backoffice tests for a documentation source rendered by a Backoffice page", () => {
    const result = decide(["docs/architecture/quality-gate-flow.md"]);

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-light" });
    expect(result.safeDocsBlockers).toEqual(
      expect.arrayContaining(["backoffice-page", "extra-command:backoffice:test"]),
    );
    expect(
      decide(["docs/architecture/quality-gate-flow.md"], { eventAction: "ready_for_review" }),
    ).toMatchObject({ runHeavy: true });
  });

  it("blocks an allowlisted docs path that also belongs to a runtime group", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    impact.groups.runtime = ["docs/example-guide.md"];

    const result = decideCiScope({ eventName: "pull_request", impact });

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-light" });
    expect(result.safeDocsBlockers).toContain("non-docs-group:runtime");
  });

  it("blocks an allowlisted docs path with a Backoffice consumer", () => {
    const impact = collectImpact({ ...inputs, changedFiles: ["docs/example-guide.md"] });
    impact.backofficePages = ["Synthetic consumer"];

    const result = decideCiScope({ eventName: "pull_request", impact });

    expect(result).toMatchObject({ runHeavy: false, safeDocsOnly: false, reason: "pr-light" });
    expect(result.safeDocsBlockers).toContain("backoffice-page");
  });

  it("requires the exact light-lane command set for allowlisted docs", () => {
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
      reason: "pr-light",
    });
    expect(decideCiScope({
      eventName: "pull_request",
      eventAction: "ready_for_review",
      impact: withAuthority,
    })).toMatchObject({
      runHeavy: true,
      highRisk: true,
    });
    expect(
      decideCiScope({ eventName: "pull_request", impact: withManual }).safeDocsBlockers,
    ).toContain("manual-validator");
  });

  it("stays heavy for overlapping runtime Markdown even if editable docs policy matches all", () => {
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
        reason: "pr-light",
      });
      expect(
        decideCiScope({ eventName: "pull_request", eventAction: "ready_for_review", impact }),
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
  ])("defers protected or high-risk path %s on ordinary PR heads, including drafts", (path) => {
    const result = decide([path], { isDraft: true });

    expect(result.runHeavy).toBe(false);
    expect(result.highRisk).toBe(true);
    expect(result.safeDocsOnly).toBe(false);
    expect(result.reason).toBe("draft-low-risk");
    expect(decide([path], { eventAction: "ready_for_review" }).runHeavy).toBe(true);
    expect(decide([path], { labels: [FULL_CI_LABEL] }).runHeavy).toBe(true);
  });

  it("keeps an unknown repository area fail-closed for classification but light on ordinary PRs", () => {
    const result = decide(["new-zone/value.custom"], { isDraft: true });

    expect(result).toMatchObject({
      runHeavy: false,
      highRisk: true,
      runPreviewHost: true,
      reason: "draft-low-risk",
    });
    expect(result.highRiskReasons).toContain("unclassified");
    expect(decide(["new-zone/value.custom"], { eventAction: "ready_for_review" })).toMatchObject({
      runHeavy: true,
      highRisk: true,
    });
  });

  it.each(["preview-host/server.mjs", ".github/workflows/ci.yml", ".node-version"])(
    "runs preview-host guards for direct or shared owner %s",
    (path) => {
      expect(decide([path], { isDraft: true }).runPreviewHost).toBe(true);
    },
  );

  it("defers classified ownerless runtime while a PR is a draft", () => {
    const impact = collectImpact({
      ...inputs,
      changedFiles: ["src/components/ExampleCard.tsx"],
    });
    expect(impact.unmappedRuntimeFiles).toEqual(["src/components/ExampleCard.tsx"]);

    const result = decideCiScope({ eventName: "pull_request", isDraft: true, impact });

    expect(result).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      highRisk: false,
      reason: "draft-low-risk",
    });
    expect(result.files).toEqual(["src/components/ExampleCard.tsx"]);
  });

  it("keeps classified ownerless runtime on the light PR lane until explicitly requested", () => {
    const result = decide(["src/components/ExampleCard.tsx"]);

    expect(result).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      highRisk: false,
      reason: "pr-light",
    });
  });

  it.each([
    [
      "config/ai_models/41-tier3-stub-placeholders.env.txt",
      "generated-site-tier3-stub-placeholders",
    ],
    ["config/ai_models/pricing.json", "ai-model-pricing"],
  ])("keeps a draft-only change to %s on full CI through its hard authority", (path, id) => {
    const impact = collectImpact({ ...inputs, changedFiles: [path] });

    expect(impact.authorities).toContainEqual(
      expect.objectContaining({ id, sourceOfTruth: path, ciStatus: "hard" }),
    );
    expect(decideCiScope({ eventName: "pull_request", isDraft: true, impact })).toMatchObject({
      runHeavy: false,
      highRisk: true,
      reason: "draft-low-risk",
      highRiskReasons: ["hard-authority"],
    });
    expect(decideCiScope({
      eventName: "pull_request",
      eventAction: "ready_for_review",
      impact,
    })).toMatchObject({
      runHeavy: true,
      highRisk: true,
      reason: "high-risk:hard-authority",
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
    expect(
      decideCiScope({ eventName: "pull_request", isDraft: true, impact: nonBlockingImpact }),
    ).toMatchObject({
      runHeavy: false,
      highRisk: false,
      reason: "draft-low-risk",
    });
  });

  it("defers owned low-risk runtime checks while a PR is a draft", () => {
    const result = decide(["src/lib/hooks/chat/useAutoFix.ts"], { isDraft: true });

    expect(result).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      highRisk: false,
      reason: "draft-low-risk",
    });
  });

  it("keeps the same runtime diff on the light PR lane until ready_for_review", () => {
    const result = decide(["src/lib/hooks/chat/useAutoFix.ts"]);

    expect(result).toMatchObject({
      runHeavy: false,
      safeDocsOnly: false,
      highRisk: false,
      reason: "pr-light",
    });
  });

  it("treats ready_for_review as ready even if the payload draft flag is stale", () => {
    const result = decide(["src/lib/hooks/chat/useAutoFix.ts"], {
      eventAction: "ready_for_review",
      isDraft: true,
    });

    expect(result).toMatchObject({ runHeavy: true, reason: "ready-runtime" });
  });

  it("runs full CI when the run-full-ci label is present", () => {
    expect(decide(["src/lib/hooks/chat/useAutoFix.ts"], { labels: [FULL_CI_LABEL] })).toMatchObject({
      runHeavy: true,
      reason: "ready-runtime",
    });
    expect(decide(["src/lib/hooks/chat/useAutoFix.ts"], { labels: ["needs-review"] })).toMatchObject({
      runHeavy: false,
      reason: "pr-light",
    });
  });

  it("runs full CI for non-draft Dependabot PRs so native auto-merge stays gated", () => {
    expect(decide(["package-lock.json"], { prUser: DEPENDABOT_LOGIN })).toMatchObject({
      runHeavy: true,
      highRisk: true,
    });
    expect(decide(["package-lock.json"], { prUser: DEPENDABOT_LOGIN, isDraft: true })).toMatchObject({
      runHeavy: false,
      reason: "draft-low-risk",
    });
  });

  describe("new heads on a ready (non-draft) preview PR", () => {
    const highRiskPaths = [
      "docs/schemas/strict/new.schema.json",
      "AGENTS.md",
      ".github/workflows/ci.yml",
      "scripts/db/run-migrations.ts",
      "package-lock.json",
      "new-zone/value.custom",
      "config/ai_models/pricing.json",
    ];

    it.each(highRiskPaths)("runs full CI when a push to a ready PR changes high-risk %s", (path) => {
      const result = decide([path], { eventAction: "synchronize" });

      expect(result).toMatchObject({ runHeavy: true, highRisk: true, safeDocsOnly: false });
      expect(result.reason).toBe(`non-draft-high-risk:${result.highRiskReasons.join(",")}`);
    });

    it.each(["opened", "reopened"])("runs full CI when a ready high-risk PR is %s", (eventAction) => {
      expect(decide(["scripts/db/run-migrations.ts"], { eventAction })).toMatchObject({
        runHeavy: true,
        reason: expect.stringMatching(/^non-draft-high-risk:/u),
      });
      expect(decide(["scripts/db/run-migrations.ts"], { eventAction, isDraft: true })).toMatchObject({
        runHeavy: false,
        reason: "draft-low-risk",
      });
    });

    it.each(highRiskPaths)("keeps a push to a draft PR light for high-risk %s", (path) => {
      expect(decide([path], { eventAction: "synchronize", isDraft: true })).toMatchObject({
        runHeavy: false,
        highRisk: true,
        reason: "draft-low-risk",
      });
    });

    it.each(["src/lib/hooks/chat/useAutoFix.ts", "src/components/ExampleCard.tsx"])(
      "keeps a push to a ready PR light when %s is not high-risk",
      (path) => {
        expect(decide([path], { eventAction: "synchronize" })).toMatchObject({
          runHeavy: false,
          highRisk: false,
          reason: "pr-light",
        });
      },
    );

    it("keeps a push to a ready PR light when it only touches safe docs", () => {
      expect(decide(["README.md", "docs/example-guide.md"], { eventAction: "synchronize" })).toMatchObject({
        runHeavy: false,
        safeDocsOnly: true,
        highRisk: false,
        reason: "safe-docs-only",
      });
    });

    it("leaves ready_for_review, the label, Dependabot, preview pushes and Master PRs unchanged", () => {
      const path = "scripts/db/run-migrations.ts";
      for (const options of [
        { eventAction: "ready_for_review" },
        { eventAction: "ready_for_review", isDraft: true },
        { eventAction: "synchronize", labels: [FULL_CI_LABEL] },
        { eventAction: "synchronize", isDraft: true, labels: [FULL_CI_LABEL] },
        { eventAction: "synchronize", prUser: DEPENDABOT_LOGIN },
        { eventName: "push", ref: "refs/heads/preview" },
      ]) {
        const result = decide([path], options);
        expect(result, JSON.stringify(options)).toMatchObject({
          runHeavy: true,
          reason: `high-risk:${result.highRiskReasons.join(",")}`,
        });
      }
      expect(decide([path], { eventAction: "synchronize", baseRef: "master" })).toMatchObject({
        runHeavy: true,
        reason: "trusted-pull_request-full",
      });
      expect(
        decide(["package-lock.json"], { eventAction: "synchronize", prUser: DEPENDABOT_LOGIN, isDraft: true }),
      ).toMatchObject({ runHeavy: false, reason: "draft-low-risk" });
      expect(
        decide(["src/lib/hooks/chat/useAutoFix.ts"], { eventAction: "synchronize", labels: [FULL_CI_LABEL] }),
      ).toMatchObject({ runHeavy: true, reason: "ready-runtime" });
    });
  });

  it("parses GitHub label JSON from the workflow payload", () => {
    expect(parseCiLabels(`["${FULL_CI_LABEL}","needs-review"]`)).toEqual([FULL_CI_LABEL, "needs-review"]);
    expect(parseCiLabels([{ name: FULL_CI_LABEL }, { name: FULL_CI_LABEL }])).toEqual([FULL_CI_LABEL]);
    expect(parseCiLabels("not-json")).toEqual([]);
  });

  it("fails an empty or unprovable PR diff into full CI", () => {
    const result = decide([], { isDraft: true });

    expect(result).toMatchObject({ runHeavy: true, highRisk: true });
    expect(result.highRiskReasons).toContain("empty-diff");
  });

  it("runs full CI for every non-PR event without trusting changed-file scope", () => {
    for (const eventName of ["push", "workflow_dispatch", "unknown-event"]) {
      expect(decide(["README.md"], { eventName })).toMatchObject({
        runHeavy: true,
        safeDocsOnly: false,
      });
    }
  });

  it("allows proven docs on preview pushes but never draft-runtime shortcuts", () => {
    const preview = { eventName: "push", ref: "refs/heads/preview", baselineVerified: true, isDraft: true };
    expect(decide(["README.md"], preview)).toMatchObject({
      runHeavy: false,
      safeDocsOnly: true,
      runPreviewHost: false,
    });
    for (const path of [
      "src/components/ExampleCard.tsx",
      ".github/workflows/ci.yml",
      "unknown/file.xyz",
    ]) {
      expect(decide([path], preview), path).toMatchObject({ runHeavy: true, safeDocsOnly: false });
    }
    expect(decide(["README.md", "src/components/ExampleCard.tsx"], preview).runHeavy).toBe(true);
  });

  it("keeps Master pushes and Master-targeting PRs full even for docs", () => {
    expect(decide(["README.md"], { eventName: "push", ref: "refs/heads/master" })).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
      runPreviewHost: true,
    });
    expect(decide(["README.md"], { baseRef: "master", isDraft: true })).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
      runPreviewHost: true,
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
    expect(result).toMatchObject({ runHeavy: true, highRisk: true });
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
    "falls back for an unprovable push base %s",
    (baseSha) => {
      expect(
        resolveCiScope({
          eventName: "push",
          ref: "refs/heads/preview", baselineVerified: true,
          baseSha,
          headSha: "b".repeat(40),
          inputs,
        }),
      ).toMatchObject({ runHeavy: true, runPreviewHost: true, reason: "classification-error" });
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
      ).toMatchObject({ runHeavy: true, safeDocsOnly: false, reason: "classification-error" });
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
      })).toMatchObject({ files: ["README.md"], runHeavy: false, classificationError: null });
      expect(resolveCiScope({
        eventName: "push", ref: "refs/heads/preview", baselineVerified: true, baseSha: headSha, headSha: baseSha, cwd, inputs,
      })).toMatchObject({ runHeavy: true, reason: "classification-error" });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("includes both sides of a rename before deciding scope", () => {
    const baseSha = "a".repeat(40);
    const headSha = "b".repeat(40);
    const result = resolveCiScope({
      eventName: "pull_request",
      isDraft: true,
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
    expect(result).toMatchObject({ runHeavy: false, highRisk: true, reason: "draft-low-risk" });
  });

  it("falls back to full CI when changed-file discovery is malformed", () => {
    const result = resolveCiScope({
      eventName: "pull_request",
      isDraft: true,
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      inputs,
      gitCommand: (() => ({
        status: 0,
        stdout: "R100\0docs/old.md\0",
        stderr: "",
      })) as never,
    });

    expect(result).toMatchObject({
      runHeavy: true,
      safeDocsOnly: false,
      highRisk: true,
      runPreviewHost: true,
      reason: "classification-error",
    });
    expect(result.classificationError).toContain("missing its destination");
  });
});
