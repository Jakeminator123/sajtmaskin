// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cliResult, collect, dbResult, envFileTarget, format, run } from "./check-access.mjs";

type Result = { code: number | null; stdout: string; missing: boolean; timedOut: boolean };
type ExecOptions = { cwd?: string; shell?: boolean; env?: NodeJS.ProcessEnv };
type Exec = (command: string, args: string[], options?: ExecOptions) => Promise<Result>;
const done = (code: number | null, stdout = ""): Result => ({ code, stdout, missing: false, timedOut: false });

const DEV_REF = "aaaaaaaaaaaaaaaaaaaa";
const PROD_REF = "bbbbbbbbbbbbbbbbbbbb";
const targets = { dev: { projectRef: DEV_REF, region: "x" }, prod: { projectRef: PROD_REF, region: "y" } };
const dbUrl = (ref: string) => `POSTGRES_URL=postgres://postgres.${ref}:x@aws-0-test.pooler.supabase.com:6543/postgres\n`;
const ledger = '{"ok":true,"host":"secret-host.example","total":57,"pending":[]}';

const fixtures: string[] = [];
function fixture(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-access-"));
  fixtures.push(root);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}
const mainCheckout = (files: Record<string, string> = {}) => fixture({ ".git/HEAD": "ref: refs/heads/x\n", ...files });
const worktree = (files: Record<string, string> = {}) => fixture({ ".git": "gitdir: elsewhere\n", ...files });

/** Stub: every tool exists and is logged in; database checks answer with the ledger. */
function recorder(overrides: (command: string, args: string[]) => Result | undefined = () => undefined) {
  const calls: string[] = [];
  const options: Array<ExecOptions | undefined> = [];
  const exec: Exec = async (command, args, callOptions) => {
    const name = path.basename(command).replace(/\.exe$/u, "");
    calls.push([name, ...args].join(" "));
    options.push(callOptions);
    return overrides(name, args) ?? done(0, args.includes("--json") ? ledger : "");
  };
  return { calls, options, exec };
}
const rowOf = (rows: Array<{ name: string }>, name: string) => rows.find((row) => row.name === name);

afterEach(() => {
  for (const root of fixtures.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("run", () => {
  it("returns the exit code and stdout of a real child without a shell", async () => {
    const result = await run(process.execPath, ["-e", "console.log('hej'); process.exit(3)"]);
    expect(result).toMatchObject({ code: 3, missing: false, timedOut: false });
    expect(result.stdout).toContain("hej");
  });

  it("gives the child the environment it is handed", async () => {
    const env = { ...process.env, CHECK_ACCESS_PROBE: "ja" };
    const result = await run(process.execPath, ["-e", "console.log(process.env.CHECK_ACCESS_PROBE ?? 'saknas')"], { env });
    expect(result.stdout).toContain("ja");
  });

  it("reports a program that does not exist as missing", async () => {
    const result = await run("finns-inte-check-access-test", []);
    expect(result).toMatchObject({ code: null, missing: true, timedOut: false });
  });

  it("gives up at the time limit and resolves", async () => {
    const started = Date.now();
    const result = await run(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 300 });
    expect(result).toMatchObject({ code: null, timedOut: true });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it.runIf(process.platform === "win32")("ends the whole process tree behind a shell at the time limit", async () => {
    const result = await run("ping", ["-n", "30", "127.0.0.1"], { shell: true, timeoutMs: 500 });
    expect(result.timedOut).toBe(true);
  });
});

describe("cliResult", () => {
  it("reads exit 0 as logged in and anything else as not logged in", () => {
    expect(cliResult("GitHub", done(0), "fix")).toEqual({ name: "GitHub", ok: true, note: "inloggad" });
    expect(cliResult("GitHub", done(1), "fix")).toMatchObject({ ok: false, note: "inte inloggad", fix: "fix" });
  });

  it("tells a missing tool and a timeout apart from a missing login", () => {
    const missing = cliResult("Render", { ...done(null), missing: true }, "render login");
    expect(missing).toEqual({ name: "Render", ok: false, note: "verktyget saknas på datorn" });
    expect(cliResult("Render", { ...done(null), timedOut: true }, "fix").note).toBe("inget svar inom tidsgränsen");
  });
});

describe("envFileTarget", () => {
  it("accepts a file that points at the database the row is named after", () => {
    const root = fixture({ dev: dbUrl(DEV_REF), prod: dbUrl(PROD_REF) });
    expect(envFileTarget(path.join(root, "dev"), "dev", targets)).toBe("ok");
    expect(envFileTarget(path.join(root, "prod"), "prod", targets)).toBe("ok");
  });

  it("rejects a file that points at the other database, and a file without an address", () => {
    const root = fixture({ dev: dbUrl(PROD_REF), prod: dbUrl(DEV_REF), empty: "OTHER=1\n" });
    expect(envFileTarget(path.join(root, "dev"), "dev", targets)).toBe("wrong");
    expect(envFileTarget(path.join(root, "prod"), "prod", targets)).toBe("wrong");
    expect(envFileTarget(path.join(root, "empty"), "dev", targets)).toBe("none");
    expect(envFileTarget(path.join(root, "missing"), "dev", targets)).toBe("none");
  });
});

describe("dbResult", () => {
  it("reports a reachable database with its migration count", () => {
    expect(dbResult("Databas dev", done(0, `${ledger}\n`), "fix")).toEqual({
      name: "Databas dev",
      ok: true,
      note: "svarar, 57 av 57 migrationer införda",
    });
  });

  it("counts a database with pending migrations as reachable", () => {
    const row = dbResult("Databas dev", done(1, '{"ok":false,"total":57,"pending":["a","b"]}'), "fix");
    expect(row.ok).toBe(true);
    expect(row.note).toContain("2 migration(er) väntar");
  });

  it("never reports a skipped, failed or hung check as reachable", () => {
    expect(dbResult("Databas dev", done(0, ""), "fix")).toMatchObject({ ok: false, note: "svarar inte" });
    expect(dbResult("Databas dev", done(1, "connect ETIMEDOUT"), "fix")).toMatchObject({ ok: false });
    expect(dbResult("Databas dev", { ...done(null), timedOut: true }, "fix").ok).toBe(false);
  });

  it("never echoes the host from the check into the row", () => {
    expect(JSON.stringify(dbResult("Databas dev", done(0, ledger), "fix"))).not.toContain("secret-host");
  });
});

describe("collect", () => {
  it("reports everything reachable in a linked main checkout with both env files", async () => {
    const root = mainCheckout({
      ".vercel/repo.json": "{}",
      ".env.local": dbUrl(DEV_REF),
      ".env.vercel.production.pulled": dbUrl(PROD_REF),
    });
    const { calls, exec } = recorder();
    const rows = await collect({ root, exec, targets });
    expect(rows.map((row) => [row.name, row.ok])).toEqual([
      ["GitHub", true],
      ["Vercel", true],
      ["Render", true],
      ["Databas dev", true],
      ["Databas produktion", true],
    ]);
    expect(calls).toContain("gh auth status --active --hostname github.com");
    // Each database check names its own env file, so a stray address in the shell cannot win.
    expect(calls.some((call) => call.includes("--env=.env.local --json"))).toBe(true);
    expect(calls.some((call) => call.includes("--env=.env.vercel.production.pulled --json --allow-insecure-ssl"))).toBe(true);
    const text = format(rows);
    expect(text).toContain("inget saknas");
    expect(text).not.toContain("secret-host");
    expect(text).not.toContain(DEV_REF);
  });

  it("starts the database check without any address from the shell, so only the checked file decides", async () => {
    // The file has only the non-pooling key; `--env` would not override a POSTGRES_URL in the shell.
    const root = mainCheckout({
      ".vercel/repo.json": "{}",
      ".env.local": dbUrl(DEV_REF).replace("POSTGRES_URL=", "POSTGRES_URL_NON_POOLING="),
    });
    const previous = process.env.POSTGRES_URL;
    process.env.POSTGRES_URL = dbUrl(PROD_REF).slice("POSTGRES_URL=".length).trim();
    try {
      const { calls, options, exec } = recorder();
      const rows = await collect({ root, exec, targets });
      expect(rowOf(rows, "Databas dev")).toMatchObject({ ok: true });
      const dbCall = calls.findIndex((call) => call.includes("--env=.env.local --json"));
      expect(dbCall).toBeGreaterThanOrEqual(0);
      const env = options[dbCall]?.env;
      expect(env).toBeDefined();
      expect(env?.PATH ?? env?.Path).toBeDefined();
      for (const key of [
        "POSTGRES_URL",
        "POSTGRES_URL_NON_POOLING",
        "STORAGE_POSTGRES_URL",
        "STORAGE_POSTGRES_URL_NON_POOLING",
        "DATABASE_URL",
      ]) {
        expect(Object.keys(env ?? {}).map((name) => name.toUpperCase())).not.toContain(key);
      }
    } finally {
      if (previous === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = previous;
    }
  });

  it("never opens a database whose env file points at the wrong project", async () => {
    const root = mainCheckout({ ".vercel/repo.json": "{}", ".env.local": dbUrl(PROD_REF) });
    const { calls, exec } = recorder();
    const rows = await collect({ root, exec, targets });
    expect(rowOf(rows, "Databas dev")).toMatchObject({ ok: false, fix: "npm run db:check-target -- --expect=dev" });
    expect(calls.some((call) => call.includes("--json"))).toBe(false);
  });

  it("flags an unlinked main checkout and a missing dev env file, but not a missing production snapshot", async () => {
    const root = mainCheckout();
    const { calls, exec } = recorder();
    const rows = await collect({ root, exec, targets });
    expect(calls.some((call) => call.includes("--json"))).toBe(false);
    expect(rowOf(rows, "Vercel")).toMatchObject({ ok: false, fix: "npm run vercel:link" });
    expect(rowOf(rows, "Databas dev")).toMatchObject({ ok: false, fix: "npm run env:pull" });
    expect(rowOf(rows, "Databas produktion")).toMatchObject({ ok: null });
    const text = format(rows);
    expect(text).toContain("2 av 5 saknas");
    expect(text).toContain("→ npm run vercel:link");
  });

  it("does not count what a worktree lacks by design as missing", async () => {
    const root = worktree();
    const { exec } = recorder();
    const rows = await collect({ root, exec, targets });
    expect(rowOf(rows, "Vercel")).toMatchObject({ ok: true });
    expect(rowOf(rows, "Databas dev")).toMatchObject({ ok: null });
    expect(rows.some((row) => row.ok === false)).toBe(false);
    expect(format(rows)).toContain("inget saknas");
  });

  it("reports a missing login with the command that fixes it", async () => {
    const root = mainCheckout({ ".vercel/repo.json": "{}" });
    const { exec } = recorder((command) => (command === "vercel" ? done(1) : undefined));
    const rows = await collect({ root, exec, targets });
    expect(rowOf(rows, "Vercel")).toMatchObject({ ok: false, note: "inte inloggad", fix: "vercel login" });
  });

  it.runIf(process.platform === "win32")("reports a tool that is not installed as missing, not as logged out", async () => {
    const root = mainCheckout({ ".vercel/repo.json": "{}" });
    const { calls, exec } = recorder((command, args) => (command === "where" && args[0] === "render" ? done(1) : undefined));
    const rows = await collect({ root, exec, targets });
    expect(rowOf(rows, "Render")).toEqual({ name: "Render", ok: false, note: "verktyget saknas på datorn" });
    expect(calls).not.toContain("render whoami -o json");
  });
});
