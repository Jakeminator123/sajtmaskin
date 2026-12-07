"use strict";

// Beroendeinstallation per session: installkommandon per pakethanterare,
// stale-lockfile-protokollet, dependency-fingerprint och install-postcondition.
// Ren extraktion ur runtime.js — ingen beteendeändring.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");

const {
  appendRuntimeLog,
  clipVerifyOutput,
  dependencyStatePathForWorkspace,
  ensurePackageCacheDirs,
  inflightBootByChat,
  readJsonIfExists,
  runInInstallSlot,
  runShellCommand,
  runtimeChildren,
  sanitizedEnv,
} = require("./shared.js");
// Ingen cykel: storage-cleanup kräver bara shared + prewarm-leases vid load
// (dess enda beroende åt detta håll är en lazy require av process-lifecycle).
const { cleanupPackageCaches } = require("./storage-cleanup.js");

// Hård tidsgräns per install-försök (M#fly1-härdning): med den globala
// install-kön får ett enda hängt `npm install` (t.ex. ett genererat
// preinstall-script som aldrig avslutas) INTE kila fast alla senare
// boots/verifies — utan timeout vore enda utvägen VM-omstart. 0 = av.
const INSTALL_TIMEOUT_MS = parseInt(
  process.env.PREVIEW_HOST_INSTALL_TIMEOUT_MS ?? `${10 * 60 * 1000}`,
  10,
);

// Stale-lockfile protocol (prod incident 2026-07-31, chat 0d52e5c9 → radix-ui):
// när Normalize/dep-completer muterar `package.json` medan en låsfil finns kvar
// blir låsfilen inaktuell. Ett `pnpm install --frozen-lockfile` mot warm
// node_modules kan då svara "Already up to date" (exit 0) UTAN att installera
// det nya beroendet, och den nya fingerprinten skrivs ändå → runtime 500:ar för
// evigt på Next Build Error-overlayn. Appen markerar därför en muterad låsfil
// som inaktuell via denna sentinel i projektfilerna; host:en kör då EN
// icke-frozen install (som får uppdatera låsfilen) och skickar den regenererade
// låsfilen tillbaka så appen kan persistera den i `engine_versions.files_json`.
// Detta är INTE "radera låsfilen som generell fix" — låsfilen behålls och
// regenereras, bara frozen-läget hoppas över för exakt denna install.
const LOCKFILE_STALE_MARKER_PATH = ".sajtmaskin/lockfile-stale.json";

const PACKAGE_MANAGER_LOCKFILES = {
  pnpm: ["pnpm-lock.yaml", "pnpm-lock.yml"],
  yarn: ["yarn.lock"],
  npm: ["package-lock.json"],
};

const PACKAGE_MANAGER_LIST_COMMAND = {
  pnpm: "pnpm ls --depth 0 --json",
  yarn: "yarn list --depth=0 --json",
  npm: "npm ls --depth=0 --json",
};

function detectPackageManager(filesJson) {
  if (
    typeof filesJson?.["pnpm-lock.yaml"] === "string" ||
    typeof filesJson?.["pnpm-lock.yml"] === "string"
  ) {
    return "pnpm";
  }
  if (typeof filesJson?.["yarn.lock"] === "string") return "yarn";
  return "npm";
}

function readStaleLockfileMarker(filesJson) {
  const raw = filesJson?.[LOCKFILE_STALE_MARKER_PATH];
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const packageManager =
      parsed.packageManager === "pnpm" ||
      parsed.packageManager === "yarn" ||
      parsed.packageManager === "npm"
        ? parsed.packageManager
        : null;
    return {
      reason: typeof parsed.reason === "string" ? parsed.reason : "lockfile marked stale",
      packageManager,
      mutatedAt: typeof parsed.mutatedAt === "string" ? parsed.mutatedAt : null,
    };
  } catch {
    return null;
  }
}

/**
 * Read the regenerated lockfile from the workspace for a package manager,
 * preferring the primary lockfile name. Returns `{ path, content }` or null.
 */
function readRegeneratedLockfile(workspaceDir, packageManager) {
  const names = PACKAGE_MANAGER_LOCKFILES[packageManager] ?? [];
  for (const name of names) {
    try {
      const content = fs.readFileSync(path.join(workspaceDir, name), "utf8");
      if (typeof content === "string" && content.length > 0) {
        return { path: name, content };
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

/**
 * Direct dependency graph declared in package.json — `dependencies` +
 * `devDependencies`. `optionalDependencies` and `peerDependencies` are skipped
 * on purpose (they may legitimately be absent from the installed graph). Used
 * by the install postcondition so a package-manager "exit 0" that installed
 * NOTHING (stale-lockfile "Already up to date") still fails closed.
 */
function requiredDirectDependencies(filesJson) {
  const raw = filesJson?.["package.json"];
  if (typeof raw !== "string") return [];
  try {
    const pkg = JSON.parse(raw);
    if (!pkg || typeof pkg !== "object") return [];
    const names = new Set();
    for (const bucket of ["dependencies", "devDependencies"]) {
      const map = pkg[bucket];
      if (map && typeof map === "object" && !Array.isArray(map)) {
        for (const [name, version] of Object.entries(map)) {
          // Skip workspace:/link:/file: specifiers — those resolve to local
          // paths the `ls` view lists inconsistently across managers.
          if (typeof version === "string" && /^(workspace|link|file):/.test(version)) {
            continue;
          }
          if (name.trim()) names.add(name.trim());
        }
      }
    }
    return [...names];
  } catch {
    return [];
  }
}

/**
 * Parse the direct dependency NAMES the package manager reports as installed
 * from its `ls`/`list --json` output. Best-effort across pnpm/npm/yarn — the
 * shapes differ. Returns a Set, or null when the output was unparseable (the
 * caller then falls back to a filesystem probe rather than false-failing).
 */
function collectInstalledDirectDepNames(rawOutput, packageManager) {
  const output = String(rawOutput || "").trim();
  if (!output) return null;
  const names = new Set();
  const addFromDepMap = (map) => {
    if (map && typeof map === "object" && !Array.isArray(map)) {
      for (const key of Object.keys(map)) names.add(key);
    }
  };
  // yarn classic emits newline-delimited JSON (`{type:"tree",...}`); npm/pnpm
  // emit a single JSON document. Try whole-document first, then line-by-line.
  const tryParse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };
  const ingest = (parsed) => {
    if (!parsed) return;
    if (Array.isArray(parsed)) {
      for (const entry of parsed) ingest(entry);
      return;
    }
    if (typeof parsed !== "object") return;
    addFromDepMap(parsed.dependencies);
    addFromDepMap(parsed.devDependencies);
    // yarn classic tree: { type:"tree", data:{ trees:[{ name:"pkg@1.2.3" }] } }
    if (parsed.type === "tree" && parsed.data && Array.isArray(parsed.data.trees)) {
      for (const tree of parsed.data.trees) {
        const label = typeof tree?.name === "string" ? tree.name : "";
        if (!label) continue;
        const at = label.lastIndexOf("@");
        const name = at > 0 ? label.slice(0, at) : label;
        if (name) names.add(name);
      }
    }
  };
  const whole = tryParse(output);
  if (whole !== undefined) {
    ingest(whole);
  } else {
    for (const line of output.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) continue;
      const parsed = tryParse(trimmed);
      if (parsed !== undefined) ingest(parsed);
    }
  }
  void packageManager;
  return names.size > 0 ? names : null;
}

/**
 * Install postcondition (prod incident 2026-07-31): after `install` exits 0,
 * confirm the declared direct dependency graph is actually present. Prefers the
 * package manager's OWN view (`pnpm ls`/`npm ls`/`yarn list --json`); only when
 * that output is unparseable does it fall back to a `node_modules/<pkg>`
 * probe — never as the sole signal (ESM/exports/optional make existsSync
 * unreliable). Fails closed if a required direct dep is missing.
 */
async function verifyInstalledDependencies(workspaceDir, filesJson, options = {}) {
  const required = requiredDirectDependencies(filesJson);
  if (required.length === 0) {
    return { ok: true, missing: [], checkedWith: "none", required };
  }
  const packageManager = options.packageManager || detectPackageManager(filesJson);
  const commandRunner =
    typeof options.commandRunner === "function" ? options.commandRunner : runShellCommand;
  const listCommand = PACKAGE_MANAGER_LIST_COMMAND[packageManager];
  let installedNames = null;
  try {
    const result = await commandRunner(listCommand, {
      cwd: workspaceDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: sanitizedEnv({ NODE_ENV: "development" }),
      timeoutMs: 60_000,
      timeoutLabel: `Dependency postcondition (${listCommand})`,
    });
    installedNames = collectInstalledDirectDepNames(result.output, packageManager);
  } catch {
    installedNames = null;
  }
  if (installedNames) {
    const missing = required.filter((name) => !installedNames.has(name));
    return { ok: missing.length === 0, missing, checkedWith: `${packageManager}-ls`, required };
  }
  // PM view unusable → filesystem fallback (secondary signal only). A remote
  // workspace (SM-080 guest) supplies its own probe; the host disk is wrong there.
  const existsProbe =
    typeof options.existsProbe === "function"
      ? options.existsProbe
      : (name) => fs.existsSync(path.join(workspaceDir, "node_modules", ...name.split("/")));
  const probed = await Promise.all(required.map(async (name) => [name, await existsProbe(name)]));
  const missing = probed.filter(([, present]) => !present).map(([name]) => name);
  return { ok: missing.length === 0, missing, checkedWith: "node_modules-fallback", required };
}

function resolveInstallCommand(filesJson) {
  const packageManager = detectPackageManager(filesJson);
  const lockfileStale = readStaleLockfileMarker(filesJson) !== null;
  const hasPnpmLock =
    typeof filesJson?.["pnpm-lock.yaml"] === "string" ||
    typeof filesJson?.["pnpm-lock.yml"] === "string";
  if (hasPnpmLock) {
    // NOTE: do NOT pass --no-optional. Prebuilt native binaries (napi-rs
    // packages like @tailwindcss/oxide, plus esbuild/sharp) ship as
    // optionalDependencies; skipping them leaves Tailwind v4 without its
    // musl `.node` on the Alpine VM and the dev server crash-loops on boot.
    //
    // Stale lockfile → run WITHOUT --frozen-lockfile as the primary command so
    // the newly-pinned dependency is actually installed and the lockfile is
    // regenerated (frozen would say "Already up to date" and install nothing).
    if (lockfileStale) {
      return {
        command: "pnpm install --no-frozen-lockfile --prod=false",
        successLabel: "pnpm install passed.",
        logLabel: "pnpm install --no-frozen-lockfile --prod=false (stale lockfile)",
        fallbackCommand: "pnpm install --no-frozen-lockfile --prod=false",
        fallbackLogLabel: "pnpm install --no-frozen-lockfile --prod=false",
        alwaysAllowFallback: true,
        packageManager,
        lockfileStale,
      };
    }
    return {
      command: "pnpm install --frozen-lockfile --prod=false",
      successLabel: "pnpm install passed.",
      logLabel: "pnpm install --frozen-lockfile --prod=false",
      fallbackCommand: "pnpm install --no-frozen-lockfile --prod=false",
      fallbackLogLabel: "pnpm install --no-frozen-lockfile --prod=false",
      alwaysAllowFallback: true,
      packageManager,
      lockfileStale,
    };
  }
  const hasYarnLock = typeof filesJson?.["yarn.lock"] === "string";
  if (hasYarnLock) {
    // Keep optional deps for the same native-binary reason as pnpm above.
    // Do not pass Yarn Classic's `--production=false`: Yarn Berry/4 rejects
    // that flag. The install runner forces NODE_ENV=development instead,
    // which keeps devDependencies for Classic while Berry installs them by
    // default. Stale lockfile → drop --frozen-lockfile so yarn may update it.
    return {
      command: lockfileStale ? "yarn install" : "yarn install --frozen-lockfile",
      successLabel: "yarn install passed.",
      logLabel: lockfileStale ? "yarn install (stale lockfile)" : "yarn install --frozen-lockfile",
      fallbackCommand: "yarn install",
      fallbackLogLabel: "yarn install",
      alwaysAllowFallback: true,
      packageManager,
      lockfileStale,
    };
  }
  const hasPackageLock = typeof filesJson?.["package-lock.json"] === "string";
  if (hasPackageLock) {
    // Stale lockfile → `npm install` (not `npm ci`): ci fails outright when the
    // lockfile disagrees with package.json, and even when it does not, it never
    // updates the lockfile. `npm install` reconciles and regenerates it.
    if (lockfileStale) {
      return {
        command: "npm install --no-audit --include=dev",
        successLabel: "npm install passed.",
        logLabel: "npm install --no-audit --include=dev (stale lockfile)",
        fallbackCommand: "npm install --no-audit --include=dev --legacy-peer-deps",
        fallbackLogLabel: "npm install --no-audit --include=dev --legacy-peer-deps",
        alwaysAllowFallback: true,
        packageManager,
        lockfileStale,
      };
    }
    return {
      command: "npm ci --no-audit --include=dev",
      successLabel: "npm ci passed.",
      logLabel: "npm ci --no-audit --include=dev",
      fallbackCommand: "npm ci --no-audit --include=dev --legacy-peer-deps",
      fallbackLogLabel: "npm ci --no-audit --include=dev --legacy-peer-deps",
      packageManager,
      lockfileStale,
    };
  }
  return {
    command: "npm install --no-audit --include=dev",
    successLabel: "npm install passed.",
    logLabel: "npm install --no-audit --include=dev",
    fallbackCommand: "npm install --no-audit --include=dev --legacy-peer-deps",
    fallbackLogLabel: "npm install --no-audit --include=dev --legacy-peer-deps",
    packageManager,
    lockfileStale,
  };
}

function isNoSpaceInstallFailure(output) {
  const text = String(output || "");
  if (!text.trim()) return false;
  // Sista alternativet är hostens EGEN formulering när en purge-och-retry
  // ändå tog slut på disk. Utan den känner den här funktionen inte igen sitt
  // eget efterspel — och npm:s ursprungliga ENOSPC-rad finns då inte kvar.
  return /ENOSPC|no space left on device|insufficient space|still out of space/i.test(text);
}

/**
 * Rotorsak för ett misslyckat install, i en form som överlever vägen till
 * appens `engine_version_error_logs`.
 *
 * Bakgrund (`SM-035`, signatur `a0bc26af7689`: 17 träffar / 4 chattar): den
 * fulla utskriften skrivs till preview-hostens egen runtime-logg, men felet som
 * KASTAS — och som är det enda appen ser — bar bara «exit code 254». npm
 * använder 254 som generisk krasch, så error-loggen kunde inte skilja slut på
 * disk från nätverksfel från en dödad barnprocess. Utan den skillnaden går
 * incidenten inte att utreda i efterhand, och det är därför den här raden
 * fanns kvar öppen i backloggen i en vecka.
 *
 * `no_output` är ingen restpost utan ett eget svar: kraschade barnprocessen
 * innan den hann skriva något är just det diagnosen.
 *
 * **Uppdatering 2026-08-21:** `no_output` var ett *för brett* svar. Två helt
 * olika dödsorsaker föll ihop där, eftersom `runShellCommand` läste bara
 * `code` ur Nodes `close`-event och kastade bort `signal`. En install som
 * kernelns OOM-killer dödar (SIGKILL) rapporterades som `exitCode: 1` med tom
 * utskrift — alltså exakt som en tyst npm-krasch. Signalen är nu bevarad, och
 * `signal` är tredje argumentet här: en dödad process säger `killed_by_signal`
 * i stället för att gömma sig i `no_output`. Det gör nästa förekomst avgörande.
 * V8:s heap-OOM behåller sin egen klass — den skriver text och dör inte av
 * signal.
 */
/**
 * Signalnamnet bakom ett skalexitvärde. `sh` rapporterar en signaldödad
 * barnprocess som sin egen exit `128 + signalnummer`, så det är i den formen en
 * OOM-dödad `npm install` faktiskt når oss — vi spawnar skalet, inte npm.
 *
 * Bara signaler som betyder något här. 128+126/127 är `sh`s egna koder för
 * «kunde inte köra» respektive «hittades inte» och är inte signaler.
 */
const SHELL_SIGNAL_EXIT_CODES = new Map([
  [130, "SIGINT"],
  [134, "SIGABRT"],
  [137, "SIGKILL"],
  [139, "SIGSEGV"],
  [143, "SIGTERM"],
]);

function signalNameFromShellExitCode(exitCode) {
  return SHELL_SIGNAL_EXIT_CODES.get(exitCode) ?? null;
}

/**
 * Meddelandet för ett install som dog utan att skriva något. Det här är den
 * text som faktiskt når appens `engine_version_error_logs`, så den måste bära
 * signalen — «(No install output captured; exit 254)» var sant men obrukbart.
 */
function describeSilentExit(attempt) {
  const signal = attempt?.signal ?? signalNameFromShellExitCode(attempt?.exitCode);
  if (signal) {
    return `(No install output captured; killed by ${signal} — the process was terminated, it did not fail on its own.)`;
  }
  return `(No install output captured; exit ${attempt?.exitCode}).`;
}

function classifyInstallFailure(output, exitCode, signal) {
  const text = String(output || "");

  // Före allt annat: dog processen av en signal? Det är ett hårdare faktum än
  // vilken text den hann skriva. Hostens egen timeout hanteras nedan och når
  // aldrig hit, eftersom den sätter exit 124 explicit.
  const signalName = typeof signal === "string" && signal ? signal : null;

  // Ordningen är inte godtycklig. Ett mönster som fångas för tidigt döljer det
  // riktiga svaret, och en klassificerare som pekar fel är sämre än ingen alls
  // — den skickar felsökningen åt fel håll med falskt självförtroende.

  // Först: hostens EGEN timeout. `runShellCommand` avslutar med exit 124 och
  // skriver «timed out after Ns and was killed». Ordet «killed» där skulle
  // annars göra varje hängd install till en OOM.
  if (exitCode === 124 || /\btimed out after \d+s and was killed\b/i.test(text)) {
    return "timeout";
  }

  // Slut på disk skriver ENOSPC och är en säkrare slutsats än signalen: en
  // full disk kan få npm dödat på vägen ut. Därför före signalgrenen.
  if (isNoSpaceInstallFailure(text)) return "no_space";

  // En uttalad OOM-utskrift slår signalen. V8 skriver «JavaScript heap out of
  // memory» och anropar sedan abort(), så processen dör MED signal och MED
  // text — och då är texten det specifika svaret. Utan den här ordningen blev
  // varje heap-OOM en anonym `killed_by_signal:SIGABRT`.
  if (/heap out of memory|out of memory|oom-kill|Killed process/i.test(text)) {
    return "out_of_memory";
  }

  // Signaldöd. Två olika vägar hit, och det är därför den här grenen behövs:
  //
  //  1. `sh` SELV dödades (vår egen process group-kill, eller en cgroup-vid
  //     OOM som tar hela gruppen). Då är code null och `signal` satt.
  //  2. npm dödades men `sh` levde och rapporterade det som sin EGEN exitkod
  //     enligt POSIX-konventionen 128+signalnummer. Det är den vanliga vägen,
  //     eftersom vi spawnar `sh -lc <kommando>` och alltså observerar skalet —
  //     inte npm. En OOM-dödad npm ger därför exit 137, inte en signal.
  //
  // Väg 2 föll tidigare rakt igenom till `no_output`/`unknown`, vilket är exakt
  // varför en OOM-dödad install inte gick att känna igen i efterhand.
  //
  // `signal` är enda auktoriteten för väg 1 — INTE `SIGNAL_EXIT_CODE`. Den
  // siffran är en sentinel vi själva sätter, och en exitkod är laglig i hela
  // 0–255: ett npm-livscykelskript som avslutar med 253 på egen hand skulle
  // annars kallas dödat. En falsk «killed_by_signal» förstör just den
  // distinktion den här ändringen finns för, så numret får inte klassa.
  if (signalName) return `killed_by_signal:${signalName}`;
  const shellSignal = signalNameFromShellExitCode(exitCode);
  if (shellSignal) return `killed_by_signal:${shellSignal}`;

  // Före `network`: npm:s 404-utskrift innehåller registry-URL:en i GET-raden,
  // så ett saknat paket skulle annars rapporteras som nätverksfel.
  if (/\bETARGET\b|\bE404\b|No matching version|is not in this registry/i.test(text)) {
    return "missing_package";
  }

  if (isPeerDependencyInstallFailure(text)) return "peer_conflict";

  // Bara otvetydiga OOM-markörer. Bart «Killed» är för brett — se timeouten ovan.
  if (/heap out of memory|out of memory|oom-kill|Killed process/i.test(text)) {
    return "out_of_memory";
  }

  if (
    /ETIMEDOUT|ENOTFOUND|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_SOCKET|EAI_AGAIN|socket hang up|npm error network/i.test(
      text,
    )
  ) {
    return "network";
  }

  if (/EACCES|EPERM|permission denied/i.test(text)) return "permissions";

  // Ingen restpost: kraschade barnprocessen innan den hann skriva något är
  // just det diagnosen, och det är det observerade 254-fallet.
  //
  // Tom sträng räcker inte som villkor. `runInstallCommandWithFallback` byter
  // redan ut en tom utskrift mot sentineln «(No install output captured; …)»,
  // så en klassificerare som bara testar `!text.trim()` skulle aldrig träffa
  // det här fallet i produktion — bara i ett test som anropar den direkt.
  if (!text.trim() || /No install output captured/i.test(text)) return "no_output";

  return exitCode === 254 ? "unknown_npm_crash" : "unknown";
}

/**
 * SM-035 diagnostics for the *next* install failure. Lives on the Error object
 * and session `/status` — never in `Error.message`. The defect signature
 * (`a0bc26af7689`) hashes the message; stuffing memory numbers or npm-debug
 * text there would mint a new signature per event and hide the class.
 */
const NPM_DEBUG_LOG_CLIP = 4000;

/** Session-isolated npm logs dir. Never the host-wide cache `_logs`. */
function npmLogsDirForWorkspace(workspaceDir) {
  if (typeof workspaceDir !== "string" || !workspaceDir.trim()) return null;
  return path.join(workspaceDir, ".sajtmaskin", "npm-logs");
}

function ensureNpmLogsDir(workspaceDir) {
  const logsDir = npmLogsDirForWorkspace(workspaceDir);
  if (!logsDir) return null;
  try {
    fs.mkdirSync(logsDir, { recursive: true });
  } catch {
    /* best-effort — install still runs */
  }
  return logsDir;
}

/** Drop leftover logs from earlier boots in this same workspace. */
function clearWorkspaceNpmLogs(workspaceDir) {
  if (typeof workspaceDir !== "string" || !workspaceDir.trim()) return;
  const logsDir = npmLogsDirForWorkspace(workspaceDir);
  if (logsDir) {
    try {
      for (const name of fs.readdirSync(logsDir)) {
        if (!/\.log$/i.test(name)) continue;
        try {
          fs.unlinkSync(path.join(logsDir, name));
        } catch {
          /* ignore locked files */
        }
      }
    } catch {
      /* missing dir */
    }
  }
  try {
    fs.unlinkSync(path.join(workspaceDir, "npm-debug.log"));
  } catch {
    /* missing */
  }
}

function listNpmDebugLogCandidates(workspaceDir) {
  const out = [];
  if (typeof workspaceDir !== "string" || !workspaceDir.trim()) return out;
  const workspaceLog = path.join(workspaceDir, "npm-debug.log");
  try {
    if (fs.statSync(workspaceLog).isFile()) out.push(workspaceLog);
  } catch {
    /* missing */
  }
  const logsDir = npmLogsDirForWorkspace(workspaceDir);
  if (!logsDir) return out;
  try {
    for (const name of fs.readdirSync(logsDir)) {
      if (!/\.log$/i.test(name)) continue;
      out.push(path.join(logsDir, name));
    }
  } catch {
    /* missing dir */
  }
  return out;
}

/** Read only the last `maxChars` UTF-8 characters. Never slurp the whole file. */
function readFileTailUtf8(filePath, maxChars) {
  const fd = fs.openSync(filePath, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (!Number.isFinite(size) || size <= 0) return "";
    const maxBytes = Math.min(size, Math.max(1, maxChars) * 4);
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, start);
    const text = buf.subarray(0, bytesRead).toString("utf8");
    return text.length <= maxChars ? text : text.slice(-maxChars);
  } finally {
    fs.closeSync(fd);
  }
}

function redactNpmLogText(text) {
  return String(text)
    .replace(
      /(authorization|token|password|secret|api[_-]?key|npm[_-]?token)\s*[:=]\s*\S+/gi,
      "$1=<redacted>",
    )
    .replace(
      /\b(npm_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9]{20,})\b/g,
      "<redacted>",
    );
}

function readLatestNpmDebugLog(workspaceDir, options = {}) {
  const notBeforeMs =
    typeof options.notBeforeMs === "number" && Number.isFinite(options.notBeforeMs)
      ? options.notBeforeMs
      : null;
  let latest = null;
  for (const file of listNpmDebugLogCandidates(workspaceDir)) {
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) continue;
      // 1s slack for coarse filesystem mtimes; still rejects prior-boot leftovers.
      if (notBeforeMs != null && st.mtimeMs + 1000 < notBeforeMs) continue;
      if (!latest || st.mtimeMs > latest.mtimeMs) {
        latest = { file, mtimeMs: st.mtimeMs, bytes: st.size };
      }
    } catch {
      /* ignore unreadable */
    }
  }
  if (!latest) return null;
  let clippedContent = null;
  try {
    clippedContent = redactNpmLogText(readFileTailUtf8(latest.file, NPM_DEBUG_LOG_CLIP));
  } catch {
    clippedContent = null;
  }
  return {
    path: path.basename(latest.file),
    mtime: new Date(latest.mtimeMs).toISOString(),
    bytes: latest.bytes,
    clippedContent,
  };
}

function collectInstallFailureDiagnostics(params = {}) {
  const mem = process.memoryUsage();
  return {
    exitCode: typeof params.exitCode === "number" ? params.exitCode : null,
    signal: typeof params.signal === "string" && params.signal ? params.signal : null,
    failureReason: typeof params.failureReason === "string" ? params.failureReason : null,
    memory: {
      freeBytes: os.freemem(),
      totalBytes: os.totalmem(),
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
    },
    concurrentRuntimes: runtimeChildren.size,
    inflightBoots: inflightBootByChat.size,
    npmDebugLog: readLatestNpmDebugLog(params.workspaceDir, {
      notBeforeMs: typeof params.sinceMs === "number" ? params.sinceMs : null,
    }),
  };
}

function formatInstallDiagnosticsForLog(diagnostics) {
  const log = diagnostics?.npmDebugLog;
  const lines = [
    `[install-diagnostics] exit=${diagnostics?.exitCode ?? "null"} signal=${diagnostics?.signal ?? "null"} reason=${diagnostics?.failureReason ?? "null"} runtimes=${diagnostics?.concurrentRuntimes ?? "null"} inflightBoots=${diagnostics?.inflightBoots ?? "null"} mem.free=${diagnostics?.memory?.freeBytes ?? "null"} mem.rss=${diagnostics?.memory?.rssBytes ?? "null"} mem.total=${diagnostics?.memory?.totalBytes ?? "null"}`,
  ];
  if (log) {
    lines.push(`[npm-debug] path=${log.path} mtime=${log.mtime} bytes=${log.bytes}`);
    if (log.clippedContent) lines.push(log.clippedContent);
  } else {
    lines.push("[npm-debug] none found");
  }
  return lines.join("\n");
}

function formatByteCount(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function isPeerDependencyInstallFailure(output) {
  const text = String(output || "");
  if (!text.trim()) return false;
  return (
    /ERESOLVE/i.test(text) ||
    /unable to resolve dependency tree/i.test(text) ||
    /peer dependency/i.test(text) ||
    /Conflicting peer dependency/i.test(text)
  );
}

// Injectable shell runner for the install attempts, so the guard tests can
// drive the ENOSPC purge/retry coordination without a real package manager.
// Production uses the real `runShellCommand`.
let installShellRunner = runShellCommand;

function setInstallShellRunnerForTesting(runner) {
  installShellRunner = typeof runner === "function" ? runner : runShellCommand;
}

async function runInstallCommandWithFallback(workspaceDir, install) {
  clearWorkspaceNpmLogs(workspaceDir);
  const npmLogsDir = ensureNpmLogsDir(workspaceDir);
  // Generated projects keep TypeScript/ESLint in devDependencies. Force every
  // package manager to include them even when the host itself runs with
  // NODE_ENV=production; ReleaseGate must never depend on ambient host mode.
  // Logs stay in the workspace so a shared cache `_logs` cannot leak across chats.
  const env = sanitizedEnv({
    NODE_ENV: "development",
    NPM_CONFIG_PRODUCTION: "false",
    NPM_CONFIG_OMIT: "",
    ...(npmLogsDir ? { NPM_CONFIG_LOGS_DIR: npmLogsDir } : {}),
  });
  // ALLA installs (live-boot + verify) går genom den globala slot-poolen så att
  // fler tunga `npm install` än `PREVIEW_HOST_INSTALL_CONCURRENCY` (default 1)
  // aldrig slåss om VM:ns RAM samtidigt (OOM-mönstret i Fly-loggarna
  // 2026-07-02). Poolen håller inga andra lås medan den väntar, så den kan inte
  // deadlocka mot verifyQueue (som bara väntar på den härifrån).
  //
  // Sloten hålls per FÖRSÖK, inte över hela installen: bara en körande
  // pakethanterare belastar RAM, och ENOSPC-purgen mellan två försök måste
  // kunna ta en EXKLUSIV slot utan att vänta in den slot anroparen själv håller.
  const runAttempt = async (command) => {
    const startedAt = Date.now();
    const result = await runInInstallSlot(() => {
      // Inne i sloten: en exklusiv purge kan inte hinna emellan mkdir och
      // pakethanterarens första cacheläsning.
      ensurePackageCacheDirs();
      return installShellRunner(command, {
        cwd: workspaceDir,
        stdio: ["ignore", "pipe", "pipe"],
        env,
        // Fail-fast: en hängd install får inte blockera den globala install-kön
        // (alla senare boots/verifies) tills VM-omstart.
        timeoutMs: INSTALL_TIMEOUT_MS > 0 ? INSTALL_TIMEOUT_MS : undefined,
        timeoutLabel: `Install (${command})`,
      });
    });
    return {
      ...result,
      durationMs: Date.now() - startedAt,
      clippedOutput: clipVerifyOutput("install", result.output),
    };
  };

  let diskFullDetected = false;
  let primary = await runAttempt(install.command);
  if (primary.exitCode === 0) {
    return {
      passed: true,
      exitCode: 0,
      durationMs: primary.durationMs,
      output: install.successLabel,
      usedFallback: false,
      peerConflictDetected: false,
      installKind: "strict_pass",
    };
  }

  // A disk-full install is not a project error and retrying the same command
  // unchanged just reproduces it. Reclaim the package cache — the one thing on
  // this host that grows without bound — and try once more. Without this the
  // VM stays wedged for every chat until someone redeploys it by hand.
  if (isNoSpaceInstallFailure(primary.output)) {
    // Vi VET vid det här laget att det var disk. Bär med det i stället för att
    // låta en senare klassificering försöka läsa ut det ur en omskriven text
    // där npm:s ursprungliga ENOSPC-rad kan ha fallit bort.
    diskFullDetected = true;
    // Exklusiv purge — och vi håller ingen slot här, eftersom primärförsöket
    // släppte sin delade slot när det returnerade. Rensningen väntar därför in
    // pågående syskon-installs i stället för att `rm -rf`:a cachen mitt under
    // deras tarball-uppackning (falskt ENOENT/EINTEGRITY vid concurrency > 1),
    // och kan inte deadlocka genom att vänta in sig själv.
    const purge = await cleanupPackageCaches({ force: true });
    const retryStartedAt = Date.now();
    const retried = await runAttempt(install.command);
    if (retried.exitCode === 0) {
      return {
        passed: true,
        exitCode: 0,
        durationMs: primary.durationMs + (Date.now() - retryStartedAt),
        output: [
          install.successLabel,
          `[quality-warning] Disk was full; reclaimed ${formatByteCount(purge.cacheBytesBefore)} of package cache and reinstalled.`,
        ].join("\n"),
        usedFallback: false,
        peerConflictDetected: false,
        installKind: "strict_pass",
      };
    }
    // Purgen kan ha löst diskproblemet och omkörningen fallit på något helt
    // annat. Behåll flaggan bara om omkörningen FORTFARANDE är disk-full —
    // annars skulle rotorsaken säga `no_space` om ett peer-konfliktfel.
    diskFullDetected = isNoSpaceInstallFailure(retried.output);
    primary = {
      ...retried,
      durationMs: primary.durationMs + retried.durationMs,
      clippedOutput: [
        diskFullDetected
          ? `[disk-full] Reclaimed ${formatByteCount(purge.cacheBytesBefore)} of package cache and retried; still out of space.`
          : `[disk-full] Reclaimed ${formatByteCount(purge.cacheBytesBefore)} of package cache; the retry got past the disk but failed for another reason.`,
        diskFullDetected
          ? `The preview VM's filesystem is full. Free space on the host (see GET /admin/storage) — this is not a fault in the generated project.`
          : `Disk space is no longer the blocker; read the attempt output below.`,
        "",
        retried.clippedOutput || "",
      ].join("\n"),
    };
  }

  const peerConflictDetected = isPeerDependencyInstallFailure(primary.output);
  if ((peerConflictDetected || install.alwaysAllowFallback) && install.fallbackCommand) {
    const fallback = await runAttempt(install.fallbackCommand);
    if (fallback.exitCode === 0) {
      const warning =
        peerConflictDetected
          ? `[quality-warning] Peer dependency conflict detected. Compatibility fallback used: ${install.fallbackLogLabel}.`
          : `[quality-warning] Primary install failed. Compatibility fallback used: ${install.fallbackLogLabel}.`;
      return {
        passed: true,
        exitCode: 0,
        durationMs: primary.durationMs + fallback.durationMs,
        output: [
          install.successLabel,
          warning,
        ].join("\n"),
        usedFallback: true,
        peerConflictDetected,
        installKind: "fallback",
      };
    }

    return {
      passed: false,
      exitCode: fallback.exitCode,
      // Klassa VARJE försök för sig, medan utskrifterna fortfarande är
      // separata. Den sammanslagna klumpen nedan innehåller båda, så en
      // klassificerare som läser den kan inte veta vilket försök som faktiskt
      // avgjorde utfallet — den skulle rapportera primärens ERESOLVE fast
      // fallbacken dog tyst.
      failureReason: diskFullDetected
        ? "no_space"
        : classifyInstallFailure(fallback.clippedOutput, fallback.exitCode, fallback.signal),
      primaryFailureReason: diskFullDetected
        ? "no_space"
        : classifyInstallFailure(primary.clippedOutput, primary.exitCode, primary.signal),
      durationMs: primary.durationMs + fallback.durationMs,
      output: [
        `[primary] ${install.logLabel} failed:`,
        primary.clippedOutput || describeSilentExit(primary),
        "",
        `[fallback] ${install.fallbackLogLabel} failed:`,
        fallback.clippedOutput || describeSilentExit(fallback),
      ].join("\n"),
      signal: fallback.signal ?? primary.signal ?? null,
      usedFallback: true,
      peerConflictDetected,
    };
  }

  return {
    passed: false,
    exitCode: primary.exitCode,
    failureReason: diskFullDetected
      ? "no_space"
      : classifyInstallFailure(primary.clippedOutput, primary.exitCode, primary.signal),
    durationMs: primary.durationMs,
    output: primary.clippedOutput || describeSilentExit(primary),
    signal: primary.signal ?? null,
    usedFallback: false,
    peerConflictDetected,
  };
}

function trimSnippet(input) {
  if (input.length <= 4000) return input;
  return input.slice(input.length - 4000);
}

// Bump when the install COMMAND policy changes (not just the deps). The
// fingerprint is mixed with this token so a policy change invalidates every
// prior `.preview-host-deps.json` on the persistent /data volume and forces a
// one-time reinstall. Without it, a workspace whose deps were installed under
// the old `--no-optional`/`--ignore-optional` policy (missing native binaries)
// would keep matching its cached fingerprint on reuse (e.g. a follow-up edit on
// an imported template) and skip the corrective reinstall — leaving Tailwind v4
// crash-looping. (Codex P2 on PR #454.)
const DEPENDENCY_INSTALL_POLICY = "2026-07-13-dev-deps-local-toolchain";

/**
 * Install telemetry shared by the host, guest and verify lanes (SM-035):
 * `installType` says how node_modules was reached — `skip` (fingerprint
 * unchanged), `warm-seed` (taken whole from the guest image's warm layer),
 * `base-seed` (warm baseline seeded, then the package manager installed only
 * the packages on top), `workspace-reuse` (verify copied the live workspace's
 * node_modules) or `cold-install` (the package manager built the whole tree;
 * it may still hit the npm cache) — and `durationMs` is the wall-clock time of
 * that step, seed and delta install included.
 *
 * `details` carries optional seed facts for comparing before/after an image
 * change: `seedMethod`, `seedDurationMs` and `deltaPackageCount`. Only known
 * keys with valid values are kept. `seedMethod` is `in-place` (the guest's
 * `live` workspace took over the image's baseline directory, H27), `copy`
 * (older images) or `hardlink` (images built between #1916 and H27).
 */
const INSTALL_TYPES = ["skip", "warm-seed", "base-seed", "workspace-reuse", "cold-install"];
const SEED_METHODS = ["in-place", "copy", "hardlink"];

function pickInstallMetricDetails(source) {
  const out = {};
  if (!source || typeof source !== "object") return out;
  if (SEED_METHODS.includes(source.seedMethod)) out.seedMethod = source.seedMethod;
  for (const key of ["seedDurationMs", "deltaPackageCount"]) {
    if (Number.isFinite(source[key]) && source[key] >= 0) out[key] = Math.round(source[key]);
  }
  return out;
}

function installMetrics(installType, startedAtMs, seededFrom = null, details = null) {
  return {
    installType,
    durationMs: Math.max(0, Date.now() - startedAtMs),
    seededFrom,
    ...pickInstallMetricDetails(details),
  };
}

/**
 * True when the install is a plain `npm install` without a lockfile — the only
 * shape where seeding the warm baseline first and installing on top is safe
 * (`npm ci` deletes node_modules; pnpm/yarn lay the tree out differently).
 */
function canInstallOnWarmBase(filesJson, install) {
  if (!install || install.packageManager !== "npm" || install.lockfileStale) return false;
  return !["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-lock.yml", "yarn.lock"].some(
    (name) => typeof filesJson?.[name] === "string",
  );
}

function dependencyFingerprint(filesJson) {
  const hash = createHash("sha256");
  hash.update("policy:");
  hash.update(DEPENDENCY_INSTALL_POLICY);
  hash.update("\n");
  for (const key of ["package.json", "package-lock.json", "pnpm-lock.yaml", "pnpm-lock.yml", "yarn.lock"]) {
    if (typeof filesJson[key] === "string") {
      hash.update(key);
      hash.update("\n");
      hash.update(filesJson[key]);
      hash.update("\n");
    }
  }
  return hash.digest("hex");
}

function readDependencyFingerprintForWorkspace(workspaceDir) {
  const state = readJsonIfExists(dependencyStatePathForWorkspace(workspaceDir));
  if (!state || typeof state !== "object") return null;
  const fingerprint =
    typeof state.fingerprint === "string" && state.fingerprint.trim().length > 0
      ? state.fingerprint.trim()
      : null;
  return fingerprint;
}

function tryShareNodeModules(params) {
  const {
    sourceWorkspaceDir,
    targetWorkspaceDir,
    expectedFingerprint,
  } = params;
  if (!expectedFingerprint) {
    return { reused: false, reason: "missing_fingerprint" };
  }
  const sourceFingerprint = readDependencyFingerprintForWorkspace(sourceWorkspaceDir);
  if (!sourceFingerprint || sourceFingerprint !== expectedFingerprint) {
    return { reused: false, reason: "fingerprint_mismatch" };
  }

  const sourceNodeModules = path.join(sourceWorkspaceDir, "node_modules");
  const targetNodeModules = path.join(targetWorkspaceDir, "node_modules");
  if (!fs.existsSync(sourceNodeModules)) {
    return { reused: false, reason: "source_node_modules_missing" };
  }

  fs.rmSync(targetNodeModules, { recursive: true, force: true });

  try {
    // Verify workspaces must never point at the live workspace. A subsequent
    // tool invocation may write caches or metadata under node_modules; a
    // symlink would mutate the running site's dependency tree.
    fs.cpSync(sourceNodeModules, targetNodeModules, { recursive: true });
    return { reused: true, method: "copy" };
  } catch (error) {
    return {
      reused: false,
      reason: `share_failed:${error instanceof Error ? error.message : "unknown"}`,
    };
  }
}

// Injectable runners for the LIVE-boot install path (`runInstallCommand`), so
// the guard tests can drive the stale-lockfile / postcondition / fingerprint
// flow without a real package manager. Production uses the real runners.
let bootInstallRunner = runInstallCommandWithFallback;
let bootPostconditionRunner = null;

async function runInstallCommand(workspaceDir, previewSessionId, filesJson) {
  const startedAtMs = Date.now();
  const fingerprint = dependencyFingerprint(filesJson);
  const install = resolveInstallCommand(filesJson);
  const nodeModulesDir = path.join(workspaceDir, "node_modules");
  const priorDeps = readJsonIfExists(dependencyStatePathForWorkspace(workspaceDir));
  // Stale-lockfile marker forces the reconcile even on a fingerprint match
  // (Bugbot finding 2): a prior boot may have stamped this exact fingerprint
  // BEFORE the lockfile was marked stale (e.g. warm node_modules + a
  // just-pinned dep), so a plain fingerprint-equality skip would ignore the
  // marker forever and never run the one non-frozen install. When the marker is
  // present we always fall through to the (non-frozen) install + postcondition;
  // `runInstallCommand` clears the marker on success by returning the
  // regenerated lockfile for persistence.
  if (
    fingerprint &&
    priorDeps &&
    priorDeps.fingerprint === fingerprint &&
    fs.existsSync(nodeModulesDir) &&
    !install.lockfileStale
  ) {
    await appendRuntimeLog(
      previewSessionId,
      `Skipping npm install; dependency fingerprint unchanged (${fingerprint.slice(0, 12)}).`,
    );
    return {
      installed: false,
      skipped: true,
      usedFallback: false,
      peerConflictDetected: false,
      installKind: "skipped",
      dependencyFingerprint: fingerprint,
      ...installMetrics("skip", startedAtMs),
    };
  }
  if (install.lockfileStale && fingerprint && priorDeps?.fingerprint === fingerprint) {
    await appendRuntimeLog(
      previewSessionId,
      `Dependency fingerprint unchanged (${fingerprint.slice(0, 12)}) but a stale-lockfile marker is present; forcing a non-frozen reconcile with ${install.logLabel} instead of skipping.`,
    );
  }
  const priorFingerprint =
    priorDeps && typeof priorDeps.fingerprint === "string"
      ? priorDeps.fingerprint.slice(0, 12)
      : "none";
  await appendRuntimeLog(
    previewSessionId,
    `Dependency fingerprint changed (prior=${priorFingerprint}, next=${fingerprint.slice(0, 12)}); installing with ${install.logLabel}.`,
  );
  const installStartedAtMs = Date.now();
  const installResult = await bootInstallRunner(workspaceDir, install);
  if (installResult.passed) {
    // Postcondition BEFORE stamping the fingerprint: a package manager can exit
    // 0 while installing nothing (stale-lockfile "Already up to date"). Confirm
    // the declared direct dependency graph is actually present; only then write
    // the fingerprint, so a failed postcondition leaves the state untouched and
    // the next boot re-runs install instead of skipping on a false "installed".
    const postcondition = await verifyInstalledDependencies(workspaceDir, filesJson, {
      packageManager: install.packageManager,
      commandRunner: bootPostconditionRunner ?? undefined,
    });
    if (!postcondition.ok) {
      await appendRuntimeLog(
        previewSessionId,
        `${install.logLabel} exited 0 but the dependency postcondition failed (checked via ${postcondition.checkedWith}): missing ${postcondition.missing.join(", ")}. Not stamping dependency fingerprint so the next boot re-runs install.`,
      );
      throw new Error(
        `Dependency postcondition failed after install: missing ${postcondition.missing.join(", ")} (checked via ${postcondition.checkedWith}).`,
      );
    }
    fs.writeFileSync(
      dependencyStatePathForWorkspace(workspaceDir),
      JSON.stringify({ fingerprint }, null, 2),
      "utf8",
    );
    if (installResult.usedFallback) {
      const fallbackReason = installResult.peerConflictDetected
        ? "encountered peer dependency conflicts"
        : "primary install failed";
      await appendRuntimeLog(
        previewSessionId,
        `${install.logLabel} ${fallbackReason}; fallback ${install.fallbackLogLabel} succeeded.`,
      );
      await appendRuntimeLog(
        previewSessionId,
        trimSnippet(installResult.output || install.successLabel),
      );
    } else {
      await appendRuntimeLog(previewSessionId, `${install.logLabel} completed.`);
    }
    // Stale lockfile was reconciled by the non-frozen install above: read the
    // regenerated lockfile so the caller can persist it back into the version
    // files and clear the stale marker (closing the loop — never "delete the
    // lockfile forever").
    if (install.lockfileStale) {
      const regeneratedLockfile = readRegeneratedLockfile(workspaceDir, install.packageManager);
      if (regeneratedLockfile) {
        await appendRuntimeLog(
          previewSessionId,
          `Regenerated ${regeneratedLockfile.path} after non-frozen install; returning it for persistence and clearing the stale marker.`,
        );
        return {
          installed: true,
          packageManager: install.packageManager,
          regeneratedLockfile,
          staleCleared: true,
          usedFallback: Boolean(installResult.usedFallback),
          peerConflictDetected: Boolean(installResult.peerConflictDetected),
          installKind: installResult.usedFallback ? "fallback" : "strict_pass",
          dependencyFingerprint: fingerprint,
          ...installMetrics("cold-install", startedAtMs),
        };
      }
    }
    return {
      installed: true,
      packageManager: install.packageManager,
      usedFallback: Boolean(installResult.usedFallback),
      peerConflictDetected: Boolean(installResult.peerConflictDetected),
      installKind: installResult.usedFallback ? "fallback" : "strict_pass",
      dependencyFingerprint: fingerprint,
      ...installMetrics("cold-install", startedAtMs),
    };
  }

  // Föredra runnerns klassning: den gjordes per försök, medan `output` här är
  // den sammanslagna klumpen. Fallbacken finns för injicerade testrunners som
  // inte sätter fältet.
  const failureReason =
    installResult.failureReason ??
    classifyInstallFailure(installResult.output, installResult.exitCode, installResult.signal);
  const priorReason =
    installResult.primaryFailureReason && installResult.primaryFailureReason !== failureReason
      ? ` after ${installResult.primaryFailureReason}`
      : "";
  const diagnostics = collectInstallFailureDiagnostics({
    workspaceDir,
    sinceMs: installStartedAtMs,
    exitCode: installResult.exitCode,
    signal: installResult.signal,
    failureReason,
  });
  await appendRuntimeLog(
    previewSessionId,
    `${install.logLabel} failed (${failureReason}${priorReason}).\n${trimSnippet(installResult.output || "")}\n${formatInstallDiagnosticsForLog(diagnostics)}`,
  );
  // Rotorsaken måste sitta i det KASTADE felet, inte bara i runtime-loggen —
  // det är felmeddelandet som når appens error-log. Se `classifyInstallFailure`.
  // Diagnostiken (minne, npm-debug, samtidiga runtimes) ligger på Error-objektet
  // och sessionen — inte i message — så defektsignaturen för SM-035 är oförändrad.
  const error = new Error(
    `${install.logLabel} failed with exit code ${installResult.exitCode ?? "unknown"} (${failureReason}${priorReason})`,
  );
  error.installDiagnostics = { ...diagnostics, ...installMetrics("cold-install", startedAtMs) };
  throw error;
}

function setBootInstallRunnersForTesting(params = {}) {
  bootInstallRunner =
    typeof params.installRunner === "function"
      ? params.installRunner
      : runInstallCommandWithFallback;
  bootPostconditionRunner =
    typeof params.postconditionCommandRunner === "function"
      ? params.postconditionCommandRunner
      : null;
}

module.exports = {
  LOCKFILE_STALE_MARKER_PATH,
  DEPENDENCY_INSTALL_POLICY,
  detectPackageManager,
  readStaleLockfileMarker,
  readRegeneratedLockfile,
  requiredDirectDependencies,
  collectInstalledDirectDepNames,
  verifyInstalledDependencies,
  resolveInstallCommand,
  isNoSpaceInstallFailure,
  classifyInstallFailure,
  collectInstallFailureDiagnostics,
  formatInstallDiagnosticsForLog,
  isPeerDependencyInstallFailure,
  INSTALL_TIMEOUT_MS,
  npmLogsDirForWorkspace,
  clearWorkspaceNpmLogs,
  readLatestNpmDebugLog,
  runInstallCommandWithFallback,
  dependencyFingerprint,
  INSTALL_TYPES,
  SEED_METHODS,
  installMetrics,
  pickInstallMetricDetails,
  canInstallOnWarmBase,
  tryShareNodeModules,
  runInstallCommand,
  setBootInstallRunnersForTesting,
  setInstallShellRunnerForTesting,
};
