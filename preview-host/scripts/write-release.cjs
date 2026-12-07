'use strict';

const fs = require("node:fs");
const { isSourceSha } = require("../src/release.js");
const { isGuestFingerprint } = require("../src/guest-image.js");

// H22: `guestFingerprint` is the guest build content this host's source
// expects; /health compares it with the tag of PREVIEW_GUEST_IMAGE.
function writeRelease(sourceSha, outputPath, guestFingerprint) {
  if (!isSourceSha(sourceSha)) {
    throw new Error("PREVIEW_HOST_BUILD_SHA must be a full lowercase Git commit SHA. Use npm run deploy.");
  }
  if (!isGuestFingerprint(guestFingerprint)) {
    throw new Error("PREVIEW_HOST_GUEST_FINGERPRINT must be the 64-character guest fingerprint. Use npm run deploy.");
  }
  fs.writeFileSync(outputPath, `${JSON.stringify({ schemaVersion: 1, sourceSha, guestFingerprint })}\n`);
}

if (require.main === module) {
  try {
    writeRelease(process.argv[2], process.argv[3] || "build-release.json", process.argv[4]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { writeRelease };
