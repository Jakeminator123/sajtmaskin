"use strict";

// H22 image build step: bakes the source commit and the guest fingerprint
// that `npm --prefix preview-host run deploy` passes as build args. A build
// without both fails, so every guest image can be traced to its content.

const fs = require("node:fs");
const { isGuestFingerprint, isSourceSha } = require("../lib/release.js");

function writeGuestRelease(sourceSha, fingerprint, outputPath) {
  if (!isSourceSha(sourceSha)) {
    throw new Error("GUEST_SOURCE_SHA must be a full lowercase Git commit SHA. Build the guest image with npm --prefix preview-host run deploy.");
  }
  if (!isGuestFingerprint(fingerprint)) {
    throw new Error("GUEST_FINGERPRINT must be the 64-character guest fingerprint. Build the guest image with npm --prefix preview-host run deploy.");
  }
  fs.writeFileSync(outputPath, `${JSON.stringify({ schemaVersion: 1, sourceSha, fingerprint })}\n`);
}

if (require.main === module) {
  try {
    writeGuestRelease(process.argv[2], process.argv[3], process.argv[4] || "guest-release.json");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { writeGuestRelease };
