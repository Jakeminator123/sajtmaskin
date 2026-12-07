'use strict';

// H22: which guest image this host runs, and whether it is the one the host's
// own source expects.
//
// The deploy command tags every guest image `g<12 hex fingerprint>-<9 hex
// commit>` (scripts/lib/guest-fingerprint.cjs computes the fingerprint from
// the guest's build content at a commit) and bakes the full fingerprint the
// host expects into build-release.json. `/health` compares the two. Only the
// image tag is reported: never the guest token or any other secret.

const path = require("node:path");
const { isSourceSha, readReleaseMetadata } = require("./release.js");

const SHORT_FINGERPRINT_LENGTH = 12;
const IMAGE_TAG_RE = /^g([a-f0-9]{12})-([a-f0-9]{9})$/;
// Docker tag grammar.
const DOCKER_TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function isImageTag(value) {
  return typeof value === "string" && DOCKER_TAG_RE.test(value);
}

function isGuestFingerprint(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function shortGuestFingerprint(fingerprint) {
  return isGuestFingerprint(fingerprint) ? fingerprint.slice(0, SHORT_FINGERPRINT_LENGTH) : null;
}

function guestImageTag(fingerprint, sourceSha) {
  if (!isGuestFingerprint(fingerprint) || !isSourceSha(sourceSha)) {
    throw new Error("A guest image tag needs the 64-hex guest fingerprint and the full source commit SHA.");
  }
  return `g${fingerprint.slice(0, SHORT_FINGERPRINT_LENGTH)}-${sourceSha.slice(0, 9)}`;
}

/** Tag of `registry/app:tag[@digest]`, or null for a digest-only or invalid reference. */
function imageTagFromRef(imageRef) {
  if (typeof imageRef !== "string" || !imageRef.trim()) return null;
  const withoutDigest = imageRef.trim().split("@")[0];
  const name = withoutDigest.slice(withoutDigest.lastIndexOf("/") + 1);
  const colon = name.lastIndexOf(":");
  if (colon < 0) return null;
  const tag = name.slice(colon + 1);
  return isImageTag(tag) ? tag : null;
}

/** The short fingerprint a tag carries; null for older tags (`sha-…`, `deployment-…`). */
function fingerprintFromImageTag(tag) {
  const match = typeof tag === "string" ? IMAGE_TAG_RE.exec(tag) : null;
  return match ? match[1] : null;
}

function readExpectedGuestFingerprint(filePath = path.join(__dirname, "../build-release.json")) {
  const metadata = readReleaseMetadata(filePath);
  return isGuestFingerprint(metadata?.guestFingerprint) ? metadata.guestFingerprint : null;
}

/**
 * `/health.guest`. `current` is null when either side is unknown: an image
 * built before H22, a host build without the expected fingerprint, or no
 * guest image at all.
 */
function describeGuestImage(imageRef, expectedFingerprint) {
  const imageTag = imageTagFromRef(imageRef);
  const fingerprint = fingerprintFromImageTag(imageTag);
  const expected = shortGuestFingerprint(expectedFingerprint);
  return {
    imageTag,
    fingerprint,
    expectedFingerprint: expected,
    current: fingerprint && expected ? fingerprint === expected : null,
  };
}

module.exports = {
  SHORT_FINGERPRINT_LENGTH,
  describeGuestImage,
  fingerprintFromImageTag,
  guestImageTag,
  imageTagFromRef,
  isGuestFingerprint,
  isImageTag,
  readExpectedGuestFingerprint,
  shortGuestFingerprint,
};
