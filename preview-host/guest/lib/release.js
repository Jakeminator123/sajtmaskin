"use strict";

// H22: the guest image's identity. `scripts/write-guest-release.cjs` writes it
// at image build time from the deploy command's build args; the agent's
// /health reports it as `release`. Null when the file is missing or invalid
// (a local run, or an image built before H22).

const fs = require("node:fs");

const RELEASE_FILE_NAME = "guest-release.json";

function isSourceSha(value) {
  return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}

function isGuestFingerprint(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function readGuestRelease(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (data?.schemaVersion === 1 && isSourceSha(data.sourceSha) && isGuestFingerprint(data.fingerprint)) {
      return Object.freeze({ sourceSha: data.sourceSha, fingerprint: data.fingerprint });
    }
  } catch {
    // No baked identity.
  }
  return null;
}

module.exports = { RELEASE_FILE_NAME, isGuestFingerprint, isSourceSha, readGuestRelease };
