'use strict';

// H22: is the guest image in use the one origin/master or origin/preview
// builds? Reads only the host's public /health and Git objects; never Fly.
//
//   exit 0  the image in use matches origin/master or origin/preview; or, as
//           a warning (outcome "pending"), the host predates H22 and cannot
//           say which image it runs: nobody can act on that before the first
//           deploy, and an alarm that is red every day stops being read
//   exit 1  it matches neither (or predates fingerprints): run the deploy
//   exit 2  the answer is unknown (no answer from /health in three attempts,
//           no guest image or a Git failure), never reported as "old image"
//
// Run by `npm run preview-host:guest-status` and the daily workflow
// .github/workflows/preview-guest-image.yml.

const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { GUEST_DIR, gitReader, readGuestTree } = require("./lib/guest-fingerprint.cjs");
const { fetchHealth, healthUrlFromFlyConfig } = require("./deploy.cjs");
const { isImageTag, shortGuestFingerprint } = require("../src/guest-image.js");

const BRANCHES = ["master", "preview"];
const DEPLOY = "npm --prefix preview-host run deploy";
const FIRST_IMAGE_DOC = "preview-host/guest/README.md, avsnittet Första gästbilden";
const HEALTH_ATTEMPTS = 3;
const HEALTH_DELAY_MS = 5_000;

function result(exitCode, outcome, message) {
  return { exitCode, outcome, message };
}

async function guestStatus({
  hostDir = path.join(__dirname, ".."),
  fetch = true,
  readGit = gitReader(hostDir),
  runGit = (args) => spawnSync("git", args, { cwd: hostDir, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" }),
  getHealth = fetchHealth,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (fetch) {
    const fetched = runGit(["fetch", "--quiet", "origin", ...BRANCHES]);
    if (fetched?.error || fetched?.status !== 0) {
      return result(2, "unknown", "Kunde inte hämta origin/master och origin/preview med git fetch. Det säger inget om gästavbilden; kör om kommandot.");
    }
  }
  const expected = {};
  for (const branch of BRANCHES) {
    try {
      expected[branch] = shortGuestFingerprint(readGuestTree(`origin/${branch}`, { readGit, guestDir: GUEST_DIR }).fingerprint);
    } catch (error) {
      return result(2, "unknown", `Kunde inte räkna gästens fingeravtryck på origin/${branch} (${error.message}). Det säger inget om gästavbilden.`);
    }
  }

  const healthUrl = healthUrlFromFlyConfig(hostDir);
  // One slow or dropped answer must not turn the daily job red.
  let answer = null;
  let lastError = null;
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS && !answer; attempt += 1) {
    try {
      answer = { health: await getHealth(healthUrl) };
    } catch (error) {
      lastError = error;
      if (attempt < HEALTH_ATTEMPTS) await sleep(HEALTH_DELAY_MS);
    }
  }
  if (!answer) {
    return result(2, "unknown", `Kunde inte läsa ${healthUrl} efter ${HEALTH_ATTEMPTS} försök (${lastError?.message || "okänt fel"}). Det säger inget om gästavbilden; kör om jobbet eller kontrollera fly status -a vm-fly-jakem.`);
  }
  const guest = answer.health?.guest;
  if (!guest || typeof guest !== "object") {
    // Not an error: until the host is deployed with H22 nobody can act on it.
    return result(0, "pending", `${healthUrl} svarar men saknar fältet guest: hosten är deployad före H22 och kan inte visa vilken gästavbild som används, så larmet är inte skarpt än. Det börjar gälla vid nästa ${DEPLOY} från preview eller master (läs ${FIRST_IMAGE_DOC} först). Tills dess är detta en varning, inte ett fel.`);
  }
  const imageTag = isImageTag(guest.imageTag) ? guest.imageTag : null;
  if (!imageTag) {
    return result(2, "unknown", `${healthUrl} visar ingen gästavbild (PREVIEW_GUEST_IMAGE saknas eller är ogiltig på hosten). Kontrollera hostens Fly-hemligheter och kör ${DEPLOY}.`);
  }
  const live = typeof guest.fingerprint === "string" && /^[a-f0-9]{12}$/.test(guest.fingerprint) ? guest.fingerprint : null;
  if (!live) {
    return result(1, "stale", `Gästavbilden i drift (${imageTag}) saknar fingeravtryck i taggen och är byggd för hand före H22; origin/master väntar sig ${expected.master} och origin/preview ${expected.preview}. Kör ${DEPLOY} -- --first-guest-image från en uppdaterad checkout av preview eller master när H27 är mergad (${FIRST_IMAGE_DOC}).`);
  }
  const matches = BRANCHES.filter((branch) => expected[branch] === live);
  if (matches.length === 0) {
    return result(1, "stale", `Gästavbilden i drift (${imageTag}, fingeravtryck ${live}) matchar varken origin/master (${expected.master}) eller origin/preview (${expected.preview}). Kör ${DEPLOY} från en uppdaterad checkout av den gren hosten ska följa.`);
  }
  return result(0, "ok", `OK: gästavbilden i drift (${imageTag}) matchar ${matches.map((branch) => `origin/${branch}`).join(" och ")} (fingeravtryck ${live}).`);
}

/** How an outcome is printed: a GitHub Actions annotation in the workflow, plain text locally. */
function formatOutcome(outcome, { inActions }) {
  if (outcome.outcome === "pending") {
    return { stream: "warn", text: inActions ? `::warning title=Gästavbild::${outcome.message}` : `VARNING: ${outcome.message}` };
  }
  if (outcome.exitCode === 0) return { stream: "log", text: outcome.message };
  return { stream: "error", text: inActions ? `::error title=Gästavbild::${outcome.message}` : outcome.message };
}

function parseArgs(args) {
  if (args.some((arg) => arg !== "--no-fetch") || new Set(args).size !== args.length) {
    throw new Error("Usage: node preview-host/scripts/guest-status.cjs [--no-fetch]");
  }
  return { fetch: !args.includes("--no-fetch") };
}

if (require.main === module) {
  (async () => {
    const outcome = await guestStatus(parseArgs(process.argv.slice(2)));
    const { stream, text } = formatOutcome(outcome, { inActions: process.env.GITHUB_ACTIONS === "true" });
    console[stream](text);
    process.exitCode = outcome.exitCode;
  })().catch((error) => {
    console.error(error?.message || "guest-status failed");
    process.exitCode = 2;
  });
}

module.exports = { formatOutcome, guestStatus };
