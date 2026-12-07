'use strict';

const fs = require("node:fs");
const path = require("node:path");

function isSourceSha(value) {
  return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}

const DEFAULT_RELEASE_FILE = path.join(__dirname, "../build-release.json");

/** The parsed build metadata when it names a valid commit, otherwise null. */
function readReleaseMetadata(filePath = DEFAULT_RELEASE_FILE) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (data?.schemaVersion === 1 && isSourceSha(data.sourceSha)) return data;
  } catch {
    // Local starts and older/manual images may have no build metadata.
  }
  return null;
}

// Build metadata belongs to this image, never to the main app's environment.
// Missing/invalid metadata keeps health useful without claiming a release match.
function readReleaseIdentity(filePath = DEFAULT_RELEASE_FILE) {
  const data = readReleaseMetadata(filePath);
  return data
    ? Object.freeze({ sourceSha: data.sourceSha, status: "identified" })
    : Object.freeze({ sourceSha: null, status: "unknown" });
}

module.exports = { isSourceSha, readReleaseIdentity, readReleaseMetadata };
