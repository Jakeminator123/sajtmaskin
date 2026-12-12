// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cliResult, collect, dbResult, format } from "./check-access.mjs";

type Result = { code: number | null; stdout: string; missing: boolean; timedOut: boolean };
const done = (code: number | null, stdout = ""): Result => ({ code, stdout, missing: false, timedOut: false });

const fixtures: string[] = [];
function fixture(files: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-access-"));
  fixtures.push(root);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "");
  }
  return root;
}
afterEach(() => {
  for (const root of fixtures.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("cliResult", () => {
  it("reads exit 0 as logged in and anything else as not logged in", () => {
    expect(cliResult("GitHub", done(0), "fix")).toEqual({ name: "GitHub", ok: true, note: "inloggad" });
    expect(cliResult("GitHub", done(1), "fix")).toMatchObject({ ok: false, note: "inte inloggad", fix: "fix" });
  });

  it("tells a missing tool and a timeout apart from a missing login", () => {
    expect(cliResult("Render", done(9009), "fix").note).toBe("verktyget saknas på datorn");
    expect(cliResult("Render", done(127), "fix").note).toBe("verktyget saknas på datorn");
    expect(cliResult("Render", { ...done(null), missing: true }, "fix").note).toBe("verktyget saknas på datorn");
    expect(cliResult("Render", { ...done(null), timedOut: true }, "fix").note).toBe("inget svar inom tidsgränsen");
  });
});

describe("dbResult", () => {
  const options = { configured: true, fix: "fix" };

  it("reports a reachable database with its migration count", () => {
    const row = dbResult("Databas dev", done(0, '{"ok":true,"host":"h","total":57,"pending":[]}\n'), options);
    expect(row).toEqual({ name: "Databas dev", ok: true, note: "svarar, 57 av 57 migrationer införda" });
  });

  it("counts a database with pending migrations as reachable", () => {
    const row = dbResult("Databas dev", done(1, '{"ok":false,"total":57,"pending":["a","b"]}'), options);
    expect(row.ok).toBe(true);
    expect(row.note).toContain("2 migration(er) väntar");
  });

  it("never reports a skipped or failed check as reachable", () => {
    expect(dbResult("Databas dev", done(0, ""), options).ok).toBe(false);
    expect(dbResult("Databas dev", done(1, "connect ETIMEDOUT"), options)).toMatchObject({ ok: false, note: "svarar inte" });
    expect(dbResult("Databas dev", done(0, '{"ok":true}'), { configured: false, fix: "fix" }).ok).toBe(false);
    expect(dbResult("Databas dev", { ...done(null), timedOut: true }, options).ok).toBe(false);
  });

  it("never echoes the host from the check into the row", () => {
    const row = dbResult("Databas dev", done(0, '{"ok":true,"host":"secret-host.example","total":3,"pending":[]}'), options);
    expect(JSON.stringify(row)).not.toContain("secret-host");
  });
});

describe("collect", () => {
  const ledger = '{"ok":true,"host":"h","total":57,"pending":[]}';

  it("reports everything reachable in a linked checkout with both env files", async () => {
    const root = fixture([".vercel/repo.json", ".env.local", ".env.vercel.production.pulled"]);
    const calls: string[] = [];
    const rows = await collect({
      root,
      exec: async (command: string, args: string[]) => {
        calls.push([path.basename(command).replace(/\.exe$/u, ""), ...args].join(" "));
        return done(0, args.includes("--json") ? ledger : "");
      },
    });
    expect(rows.map((row) => [row.name, row.ok])).toEqual([
      ["GitHub", true],
      ["Vercel", true],
      ["Render", true],
      ["Databas dev", true],
      ["Databas produktion", true],
    ]);
    expect(calls).toContain("gh auth status");
    expect(calls.some((call) => call.includes("--env=.env.vercel.production.pulled"))).toBe(true);
    expect(format(rows)).toContain("allt nås");
  });

  it("flags an unlinked folder and never opens a database without its env file", async () => {
    const root = fixture([]);
    const calls: string[] = [];
    const rows = await collect({
      root,
      exec: async (command: string, args: string[]) => {
        calls.push([command, ...args].join(" "));
        return done(0, ledger);
      },
    });
    expect(calls).toHaveLength(3);
    expect(rows.find((row) => row.name === "Vercel")).toMatchObject({ ok: false, fix: "npm run vercel:link" });
    expect(rows.filter((row) => row.name.startsWith("Databas")).every((row) => !row.ok)).toBe(true);
    const text = format(rows);
    expect(text).toContain("3 av 5 saknas");
    expect(text).toContain("→ npm run vercel:link");
  });

  it("reports a missing Vercel login before the link", async () => {
    const root = fixture([]);
    const rows = await collect({
      root,
      exec: async (command: string) => done(command === "vercel" ? 1 : 0),
    });
    expect(rows.find((row) => row.name === "Vercel")).toMatchObject({ ok: false, note: "inte inloggad", fix: "vercel login" });
  });
});
