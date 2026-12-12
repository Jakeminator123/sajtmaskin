#!/usr/bin/env node
/**
 * Åtkomstkoll för en ny agentsession.
 *
 * Visar om den här checkouten når GitHub, Vercel (inloggning och länkad mapp),
 * Render och de två databaserna (dev och produktion). Skriptet loggar inte in,
 * länkar inte, hämtar inga miljöfiler och skriver inget i repot eller i en
 * databas; verktygen kan själva förnya en inloggning som håller på att gå ut.
 * Saknas något står kommandot som rättar det.
 *
 * Databaserna nås genom `check-migrations-applied.mjs`, som bara läser
 * migrationsregistret, och varje miljöfil kontrolleras mot
 * `config/db-targets.json` så att raden «dev» verkligen är dev. Kontonamn och
 * adresser skrivs aldrig ut.
 *
 * «Inloggad» betyder att verktyget har en giltig inloggning, inte att kontot
 * har rätt behörighet i projektet.
 *
 *   npm run access              en rad per tjänst, alltid exitkod 0
 *   npm run access -- --strict  exitkod 1 när något saknas
 *   npm run access -- --json
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "../db/check-db-env-target.mjs";
import { CONNECTION_KEYS } from "../db/db-target-guard.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const IS_WINDOWS = process.platform === "win32";
const TIMEOUT_MS = 25_000;
const DEV_ENV = ".env.local";
const PROD_SNAPSHOT = ".env.vercel.production.pulled";
const MIGRATION_CHECK = "scripts/db/check-migrations-applied.mjs";

/**
 * Kör ett kommando utan att visa dess utdata; svarar med exitkod och stdout.
 * `missing` betyder att programmet inte finns, `timedOut` att tidsgränsen gick ut.
 * Utan `env` ärver barnet processens miljö.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, shell?: boolean, timeoutMs?: number, env?: NodeJS.ProcessEnv }} [options]
 */
export function run(command, args, { cwd = REPO_ROOT, shell = false, timeoutMs = TIMEOUT_MS, env } = {}) {
  return new Promise((done) => {
    let stdout = "";
    let settled = false;
    let timer;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(result);
    };
    let child;
    try {
      const options = { cwd, shell, env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] };
      // Med skal skickas en färdig rad: argumentlista ihop med skal ger en Node-varning.
      // Raderna här är konstanter, aldrig indata.
      child = shell ? spawn([command, ...args].join(" "), options) : spawn(command, args, options);
    } catch {
      done({ code: null, stdout: "", missing: true, timedOut: false });
      return;
    }
    timer = setTimeout(() => {
      // Via skalet på Windows är barnet cmd.exe; verktyget under det lever kvar
      // och håller röret öppet om inte hela trädet avslutas.
      if (IS_WINDOWS && child.pid) {
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      } else {
        child.kill();
      }
      child.stdout?.destroy();
      child.unref();
      finish({ code: null, stdout, missing: false, timedOut: true });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.on("error", () => finish({ code: null, stdout, missing: true, timedOut: false }));
    child.on("close", (code) => finish({ code, stdout, missing: false, timedOut: false }));
  });
}

/**
 * Finns verktyget på datorn? På Windows svarar skalet 1 för ett saknat program,
 * samma kod som «inte inloggad», så frågan ställs till `where` i stället.
 * Utan skal (övriga plattformar) ger ett saknat program ett fel i `run`.
 */
async function toolExists(tool, exec) {
  if (!IS_WINDOWS) return true;
  const result = await exec("where.exe", [tool], { shell: false });
  return result.code === 0;
}

/** Kommandoradsverktyg: inloggad när kontrollkommandot går igenom. */
export function cliResult(name, result, fix) {
  if (result.timedOut) return { name, ok: false, note: "inget svar inom tidsgränsen", fix };
  if (result.missing) return { name, ok: false, note: "verktyget saknas på datorn" };
  if (result.code === 0) return { name, ok: true, note: "inloggad" };
  return { name, ok: false, note: "inte inloggad", fix };
}

/**
 * Pekar miljöfilen på den databas raden heter efter? Läser filen i processen
 * och jämför projektets id med `config/db-targets.json`; inget skrivs ut.
 * @returns {"ok" | "wrong" | "none"}
 */
export function envFileTarget(filePath, expect, targets = loadDbTargets()) {
  let env;
  try {
    env = parse(readFileSync(filePath));
  } catch {
    return "none";
  }
  const url = resolveConfiguredDbUrl(env);
  if (!url) return "none";
  return checkDbEnvTarget({ expect, urlValue: url.value, targets }).ok ? "ok" : "wrong";
}

/**
 * Miljön för databaskollen, utan databasadresser. `--env` skriver bara över
 * nycklar som finns i filen: har filen bara `POSTGRES_URL_NON_POOLING` och
 * skalet en egen `POSTGRES_URL` skulle barnet annars ansluta till skalets
 * adress, fast filen godkändes. Windows skiljer inte på stora och små bokstäver
 * i nyckelnamn, så jämförelsen gör det inte heller.
 */
export function envWithoutDbUrls(env = process.env) {
  const keys = new Set(CONNECTION_KEYS);
  return Object.fromEntries(Object.entries(env).filter(([key]) => !keys.has(key.toUpperCase())));
}

/** Databas: tolkar JSON-raden från `check-migrations-applied.mjs --json`. */
export function dbResult(name, result, fix) {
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
  // Utan JSON-rad har skriptet hoppat över eller fallit före svaret: aldrig grönt.
  if (!parsed) return { name, ok: false, note: "svarar inte", fix };
  const total = Number(parsed.total);
  const pending = Array.isArray(parsed.pending) ? parsed.pending.length : 0;
  if (parsed.ok === true) return { name, ok: true, note: `svarar, ${total} av ${total} migrationer införda` };
  // Databasen svarar; att migrationer väntar är en uppgift, inte ett åtkomstfel.
  return { name, ok: true, note: `svarar, ${pending} migration(er) väntar (kör inget utan eget uppdrag)` };
}

/** En rad som inte gäller här; räknas inte som saknad. */
const skipped = (name, note) => ({ name, ok: null, note });

function isWorktree(root) {
  try {
    return statSync(join(root, ".git")).isFile();
  } catch {
    return false;
  }
}

async function cliRow(name, tool, args, fix, { root, exec }) {
  if (!(await toolExists(tool, exec))) return { name, ok: false, note: "verktyget saknas på datorn" };
  // gh, vercel och render är .cmd-skal på Windows (Volta, winget) och kräver skal där.
  return cliResult(name, await exec(tool, args, { cwd: root, shell: IS_WINDOWS }), fix);
}

async function dbRow(name, envFile, expect, fix, { root, exec, targets, worktree }) {
  if (!existsSync(join(root, envFile))) {
    if (expect === "prod") return skipped(name, "ingen ögonblicksbild här; hämtas bara när uppgiften kräver produktion");
    if (worktree) return skipped(name, "ingen miljöfil i en worktree; kör kollen i huvudmappen");
    return { name, ok: false, note: "ingen miljöfil i den här mappen", fix };
  }
  const target = envFileTarget(join(root, envFile), expect, targets);
  if (target === "none") return { name, ok: false, note: "miljöfilen saknar databasadress", fix };
  if (target === "wrong") {
    return {
      name,
      ok: false,
      note: `miljöfilen pekar inte på ${expect === "prod" ? "produktionens" : "dev-"}databas; läs inget ur den`,
      fix: `npm run db:check-target -- --expect=${expect}`,
    };
  }
  // `--env` läser filen, och barnet får ingen adress ur skalet: bara filen som
  // kontrollerades ovan kan avgöra vilken databas som öppnas.
  const args = [MIGRATION_CHECK, `--env=${envFile}`, "--json"];
  if (expect === "prod") args.push("--allow-insecure-ssl");
  return dbResult(name, await exec(process.execPath, args, { cwd: root, env: envWithoutDbUrls() }), fix);
}

export async function collect({ root = REPO_ROOT, exec = run, targets = loadDbTargets() } = {}) {
  const worktree = isWorktree(root);
  const linked = existsSync(join(root, ".vercel", "repo.json")) || existsSync(join(root, ".vercel", "project.json"));
  const context = { root, exec, targets, worktree };

  const [github, vercelLogin, render, dev, prod] = await Promise.all([
    // `--active --hostname`: ett gammalt konto på en annan värd ska inte ge rött.
    cliRow("GitHub", "gh", ["auth", "status", "--active", "--hostname", "github.com"], "gh auth login --web", context),
    cliRow("Vercel", "vercel", ["whoami"], "vercel login", context),
    cliRow("Render", "render", ["whoami", "-o", "json"], "render login", context),
    dbRow("Databas dev", DEV_ENV, "dev", "npm run env:pull", context),
    dbRow("Databas produktion", PROD_SNAPSHOT, "prod", "npm run env:pull:prod-snapshot", context),
  ]);

  let vercel = vercelLogin;
  if (vercelLogin.ok) {
    if (linked) vercel = { name: "Vercel", ok: true, note: "inloggad, mappen länkad" };
    else if (worktree) vercel = { name: "Vercel", ok: true, note: "inloggad (en worktree länkas inte)" };
    else vercel = { name: "Vercel", ok: false, note: "inloggad, men mappen är inte länkad", fix: "npm run vercel:link" };
  }

  return [github, vercel, render, dev, prod];
}

export function format(rows) {
  const width = Math.max(...rows.map((row) => row.name.length));
  const mark = (row) => (row.ok === true ? "ok    " : row.ok === false ? "SAKNAS" : "–     ");
  const lines = rows.map((row) => {
    const head = `[access] ${mark(row)} ${row.name.padEnd(width)}  ${row.note}`;
    return row.ok === false && row.fix ? `${head}\n[access]        → ${row.fix}` : head;
  });
  const missing = rows.filter((row) => row.ok === false).length;
  lines.push(
    missing === 0
      ? "[access] inget saknas. Kollen läser bara; deploy, miljövariabler och databasskrivning kräver eget uppdrag."
      : `[access] ${missing} av ${rows.length} saknas. Fortsätt med det som inte kräver dem, och säg det till Jakob.`,
  );
  return lines.join("\n");
}

async function main() {
  const rows = await collect();
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows));
  else console.log(format(rows));
  if (process.argv.includes("--strict") && rows.some((row) => row.ok === false)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
