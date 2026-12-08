import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { evaluateWorkingBranchesRuleset, SPEC_PATHS } from "./check-working-branches-ruleset.mjs";

const spec = JSON.parse(readFileSync(resolve(
  ".github/rulesets/protect-working-branches.expected.json",
), "utf8"));
const botSpec = JSON.parse(readFileSync(resolve(
  ".github/rulesets/inga-borttagningar-av-bottar.expected.json",
), "utf8"));
const matching = () => ({ id: 123, ...structuredClone(spec.expected) });
const matchingBot = () => ({ id: 124, ...structuredClone(botSpec.expected) });
const adminBypass = [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }];

describe("Working-branch deletion protection", () => {
  it("protects all working branches except Dependabot's, with no app bypass and no push or merge restrictions", () => {
    expect(spec.repository).toBe("Jakeminator123/sajtmaskin");
    expect(spec.expected.target).toBe("branch");
    expect(spec.expected.enforcement).toBe("active");
    // Ägarbeslut 2026-12-08: Dependabots grenar är det enda tillagda undantaget.
    expect(spec.expected.conditions).toEqual({ ref_name: {
      include: ["~ALL"],
      exclude: ["refs/heads/master", "refs/heads/preview", "refs/heads/dependabot/**"],
    } });
    expect(spec.expected.rules).toEqual([{ type: "deletion" }]);
    expect(spec.expected.bypass_actors).toEqual(adminBypass);
    expect(evaluateWorkingBranchesRuleset(matching(), spec)).toEqual([]);
  });

  it("projects «Inga borttagningar av bottar» as live: no deletion or force-push outside Dependabot", () => {
    expect(botSpec.repository).toBe("Jakeminator123/sajtmaskin");
    expect(botSpec.expected.name).toBe("Inga borttagningar av bottar");
    expect(botSpec.expected.target).toBe("branch");
    expect(botSpec.expected.enforcement).toBe("active");
    expect(botSpec.expected.conditions).toEqual({ ref_name: {
      include: ["~ALL"], exclude: ["refs/heads/dependabot/**"],
    } });
    expect(botSpec.expected.rules).toEqual([{ type: "deletion" }, { type: "non_fast_forward" }]);
    expect(botSpec.expected.bypass_actors).toEqual(adminBypass);
    expect(evaluateWorkingBranchesRuleset(matchingBot(), botSpec)).toEqual([]);
  });

  it("audits every versioned ruleset projection", () => {
    const projections = readdirSync(resolve(".github/rulesets"))
      .filter((file) => file.endsWith(".expected.json")).sort();
    expect(projections).toEqual(
      [...SPEC_PATHS.map((path) => basename(path)), "protect-master.expected.json"].sort(),
    );
  });

  it.each([
    ["enforcement", "disabled"],
    ["target", "tag"],
    ["rules", []],
    ["rules", [{ type: "deletion" }, { type: "update" }]],
    ["conditions", { ref_name: { include: ["refs/heads/codex/*"], exclude: [] } }],
    ["bypass_actors", [
      { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
      { actor_id: 999, actor_type: "Integration", bypass_mode: "always" },
    ]],
  ])("rejects live drift in %s", (field, value) => {
    const live = matching();
    live[field] = value;
    expect(evaluateWorkingBranchesRuleset(live, spec)).toEqual([
      "working-branches ruleset drift: " + field,
    ]);
  });

  it("ignores API metadata and order but rejects missing policy fields", () => {
    const live = matching();
    live.created_at = "2026-10-22T00:00:00Z";
    live.conditions.ref_name.exclude.reverse();
    expect(evaluateWorkingBranchesRuleset(live, spec)).toEqual([]);
    const incomplete = structuredClone(spec);
    delete incomplete.expected.bypass_actors;
    expect(evaluateWorkingBranchesRuleset(live, incomplete)).toEqual([
      "invalid working-branches ruleset spec",
    ]);
  });

  it("audits in the existing read-only job even when the master audit fails", () => {
    const workflow = parse(readFileSync(resolve(
      ".github/workflows/master-ruleset-drift.yml",
    ), "utf8"));
    expect(workflow.permissions).toEqual({ contents: "read" });
    const job = workflow.jobs["protect-master"];
    expect(job.permissions).toEqual({ contents: "read" });
    const step = job.steps.find((item: { run?: string }) =>
      item.run === "node scripts/ci/check-working-branches-ruleset.mjs --read-only");
    expect(step).toBeDefined();
    expect(step.if).toBe("${{ !cancelled() }}");
    expect(step.env.GITHUB_TOKEN).toBe("${{ github.token }}");
    expect(workflow.on.pull_request).toBeUndefined();
    expect(workflow.on.pull_request_target).toBeUndefined();
  });

  it.each([
    ["ok", 0, "matches versioned policy", []],
    ["disabled", 1, "ruleset drift: enforcement", []],
    ["bypass", 1, "ruleset drift: bypass_actors", []],
    ["absent", 1, "expected exactly one", []],
    ["duplicate", 1, "expected exactly one", []],
    ["bot-absent", 1, "expected exactly one ruleset named \"Inga borttagningar av bottar\"", []],
    ["bot-drift", 1, "Inga borttagningar av bottar: working-branches ruleset drift: rules", []],
    ["list-failed", 1, "ruleset list failed: 403", []],
    ["read-failed", 1, "ruleset read failed: 404", []],
    ["partial", 1, "ruleset list is incomplete", []],
    ["invalid-list", 1, "invalid ruleset list", []],
    ["wrong-repository", 1, "repository mismatch", []],
    ["hidden-bypass", 1, "ruleset drift: bypass_actors", []],
    ["hidden-bypass", 0, "bypass actors UNVERIFIED", ["--read-only"]],
    ["hidden-bypass-disabled", 1, "ruleset drift: enforcement", ["--read-only"]],
    ["bypass", 1, "ruleset drift: bypass_actors", ["--read-only"]],
    ["null-bypass", 1, "ruleset drift: bypass_actors", ["--read-only"]],
    ["ok", 0, "including bypass actors", ["--read-only"]],
    ["ok", 1, "unknown argument", ["--read-onli"]],
  ])("real CLI verifies %s with arguments %j", (mode, status, message, cliArgs) => {
    const source = String.raw`
      import { pathToFileURL } from "node:url";
      const [target, mode, rawLive, rawBot, rawArgs] = process.argv.slice(1);
      process.argv = [process.execPath, target, ...JSON.parse(rawArgs)];
      const live = JSON.parse(rawLive);
      const bot = JSON.parse(rawBot);
      const api = "https://api.github.com/repos/Jakeminator123/sajtmaskin/rulesets";
      if (mode === "disabled" || mode === "hidden-bypass-disabled") live.enforcement = "disabled";
      // GitHub hides bypass actors for every ruleset at once.
      if (mode.startsWith("hidden-bypass")) { delete live.bypass_actors; delete bot.bypass_actors; }
      if (mode === "null-bypass") live.bypass_actors = null;
      if (mode === "bypass") live.bypass_actors.push({ actor_id: 999, actor_type: "Integration", bypass_mode: "always" });
      if (mode === "bot-drift") bot.rules = [{ type: "deletion" }];
      const list = mode === "invalid-list" ? {} : mode === "absent" ? [bot] : mode === "bot-absent" ? [live]
        : mode === "duplicate" ? [live, live, bot] : [live, bot];
      globalThis.fetch = async (url, options) => {
        if (options?.method && options.method !== "GET") throw new Error("Unexpected mutation");
        if (String(url) === api + "?per_page=100") return {
          ok: mode !== "list-failed", status: 403,
          headers: { get: () => mode === "partial" ? '<next>; rel="next"' : null },
          json: async () => list,
        };
        if (String(url) === api + "/123") return {
          ok: mode !== "read-failed", status: 404, json: async () => live,
        };
        if (String(url) === api + "/124") return { ok: true, status: 200, json: async () => bot };
        throw new Error("Unexpected URL; no network allowed");
      };
      await import(pathToFileURL(target).href);
    `;
    const result = spawnSync(process.execPath, [
      "--input-type=module", "--eval", source,
      resolve("scripts/ci/check-working-branches-ruleset.mjs"), mode,
      JSON.stringify(matching()), JSON.stringify(matchingBot()), JSON.stringify(cliArgs),
    ], {
      encoding: "utf8", timeout: 10_000,
      env: { ...process.env, GITHUB_TOKEN: "", GH_TOKEN: "", GITHUB_STEP_SUMMARY: "",
        GITHUB_REPOSITORY: mode === "wrong-repository" ? "other/repository" : spec.repository },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(status);
    expect(result.stdout + result.stderr).toContain(message);
    if (mode === "hidden-bypass" && status === 0) {
      expect(result.stderr).toContain("::warning::Partial working-branch audit");
      expect(result.stdout).not.toContain("matches versioned policy");
    }
  });
});
