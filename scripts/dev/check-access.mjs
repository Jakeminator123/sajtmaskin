#!/usr/bin/env node
/**
 * Åtkomstkoll för en ny agentsession. Läser bara.
 *
 * Visar om den här checkouten når GitHub, Vercel (inloggning och länkad mapp),
 * Render och de två databaserna (dev och produktion). Ingenting loggas in,
 * länkas, hämtas eller skrivs; saknas något står kommandot som rättar det.
 *
 * Databaserna nås genom `check-migrations-applied.mjs`, som bara läser
 * migrationsregistret. Kontonamn och adresser skrivs aldrig ut.
 *
 *   npm run access            en rad per tjänst, alltid exitkod 0
 *   npm run access -- --strict  exitkod 1 när något saknas
 *   npm run access -- --json
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TIMEOUT_MS = 25_000;
const PROD_SNAPSHOT = ".env.vercel.production.pulled";
const MIGRATION_CHECK = "scripts/db/check-migrations-applied.mjs";

/** Kör ett kommando utan att visa dess utdata; svarar med exitkod och stdout. */
export function run(command, args, { cwd = REPO_ROOT, shell = false, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((done) => {
    let stdout = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(result);
    };
    let child;
    try {
      const options = { cwd, shell, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] };
      // Med skal skickas en färdig rad: argumentlista ihop med skal ger en Node-varning.
      // Raderna här är konstanter, aldrig indata.
      child = shell ? spawn([command, ...args].join(" "), options) : spawn(command, args, options);
    } catch {
      done({ code: null, stdout: "", missing: true, timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish({ code: null, stdout, missing: false, timedOut: true });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.on("error", () => finish({ code: null, stdout, missing: true, timedOut: false }));
    child.on("close", (code) => finish({ code, stdout, missing: false, timedOut: false }));
  });
}

/** Kommandoradsverktyg: inloggad när kontrollkommandot går igenom. */
export function cliResult(name, result, fix) {
  if (result.timedOut) return { name, ok: false, note: "inget svar inom tidsgränsen", fix };
  // Via skalet ger ett saknat program 127 (sh) eller 9009 (cmd), inte ett fel.
  if (result.missing || result.code === 127 || result.code === 9009) {
    return { name, ok: false, note: "verktyget saknas på datorn", fix };
  }
  if (result.code === 0) return { name, ok: true, note: "inloggad" };
  return { name, ok: false, note: "inte inloggad", fix };
}

/** Databas: tolkar JSON-raden från `check-migrations-applied.mjs --json`. */
export function dbResult(name, result, { configured, fix }) {
  if (!configured) return { name, ok: false, note: "ingen anslutning i den här mappen", fix };
  if (result.timedOut) return { name, ok: false, note: "inget svar inom tidsgränsen", fix };
  const line = result.stdout
    .split(/\r?\n/u)
    .map((row) => row.trim())
    .findLast((row) => row.startsWith("{"));
  let parsed = null;
  try {
    parsed = line ? JSON.parse(line) : null;
  } catch {
    parsed = null;
  }
  // Utan JSON-rad har skriptet hoppat över (ingen anslutning) eller fallit före svaret.
  if (!parsed) {
    return result.code === 0
      ? { name, ok: false, note: "ingen anslutning i den här mappen", fix }
      : { name, ok: false, note: "svarar inte", fix };
  }
  const total = Number(parsed.total);
  const pending = Array.isArray(parsed.pending) ? parsed.pending.length : 0;
  if (parsed.ok === true) return { name, ok: true, note: `svarar, ${total} av ${total} migrationer införda` };
  // Databasen svarar; att migrationer väntar är en uppgift, inte ett åtkomstfel.
  return { name, ok: true, note: `svarar, ${pending} migration(er) väntar (kör inget utan eget uppdrag)` };
}

export async function collect({ root = REPO_ROOT, exec = run } = {}) {
  // gh, vercel och render är .cmd-skal på Windows (Volta, winget) och kräver skal där.
  const shell = process.platform === "win32";
  const linked = existsSync(join(root, ".vercel", "repo.json")) || existsSync(join(root, ".vercel", "project.json"));
  const hasDevEnv = existsSync(join(root, ".env.local"));
  const hasProdSnapshot = existsSync(join(root, PROD_SNAPSHOT));

  const [gh, vercel, render, dev, prod] = await Promise.all([
    exec("gh", ["auth", "status"], { cwd: root, shell }),
    exec("vercel", ["whoami"], { cwd: root, shell }),
    exec("render", ["whoami", "-o", "json"], { cwd: root, shell }),
    hasDevEnv
      ? exec(process.execPath, [MIGRATION_CHECK, "--json"], { cwd: root })
      : Promise.resolve({ code: 0, stdout: "", missing: false, timedOut: false }),
    hasProdSnapshot
      ? exec(process.execPath, [MIGRATION_CHECK, `--env=${PROD_SNAPSHOT}`, "--allow-insecure-ssl", "--json"], { cwd: root })
      : Promise.resolve({ code: 0, stdout: "", missing: false, timedOut: false }),
  ]);

  const vercelLogin = cliResult("Vercel", vercel, "vercel login");
  const vercelRow = !vercelLogin.ok
    ? vercelLogin
    : linked
      ? { name: "Vercel", ok: true, note: "inloggad, mappen länkad" }
      : { name: "Vercel", ok: false, note: "inloggad, men mappen är inte länkad", fix: "npm run vercel:link" };

  return [
    cliResult("GitHub", gh, "gh auth login --web"),
    vercelRow,
    cliResult("Render", render, "render login"),
    dbResult("Databas dev", dev, { configured: hasDevEnv, fix: "npm run env:pull (huvudmappen har filen)" }),
    dbResult("Databas produktion", prod, {
      configured: hasProdSnapshot,
      fix: "npm run env:pull:prod-snapshot (bara när uppgiften kräver produktion)",
    }),
  ];
}

export function format(rows) {
  const width = Math.max(...rows.map((row) => row.name.length));
  const lines = rows.map((row) => {
    const head = `[access] ${row.ok ? "ok    " : "SAKNAS"} ${row.name.padEnd(width)}  ${row.note}`;
    return row.ok || !row.fix ? head : `${head}\n[access]        → ${row.fix}`;
  });
  const missing = rows.filter((row) => !row.ok).length;
  lines.push(
    missing === 0
      ? "[access] allt nås. Kollen läser bara; deploy, miljövariabler och databasskrivning kräver eget uppdrag."
      : `[access] ${missing} av ${rows.length} saknas. Fortsätt med det som inte kräver dem, och säg det till Jakob.`,
  );
  return lines.join("\n");
}

async function main() {
  const rows = await collect();
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows));
  else console.log(format(rows));
  if (process.argv.includes("--strict") && rows.some((row) => !row.ok)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
