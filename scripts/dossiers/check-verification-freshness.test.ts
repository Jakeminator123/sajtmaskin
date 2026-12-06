import { describe, expect, it } from "vitest";
import { evaluateVerificationFreshness } from "./check-verification-freshness.mjs";
import { computeDossierContentHash } from "./verification-evidence.mjs";

const policy = {
  hardMaxAgeDays: 120,
  softMaxAgeDays: 180,
  warningWindowDays: 30,
};
const now = new Date("2026-08-01T14:00:00.000Z");
const HASH = `sha256:${"a".repeat(64)}`;

/** An accepted dossier whose evidence record matches its current content. */
function accepted(id: string, klass: "hard" | "soft", lastVerified: string) {
  return {
    id,
    class: klass,
    lastVerified,
    verificationStatus: "accepted",
    contentHash: HASH,
    evidence: {
      id,
      date: lastVerified,
      commit: "54423dc72",
      contentHash: HASH,
      levels: klass === "hard" ? ["build", "demo", "live"] : ["build", "demo"],
      runUrl: "https://github.com/Jakeminator123/sajtmaskin/actions/runs/1",
    },
  };
}

describe("dossier verification freshness", () => {
  it("uses a shorter cadence for provider-coupled dossiers", () => {
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [accepted("hard-old", "hard", "2026-03-01"), accepted("soft-old", "soft", "2026-03-01")],
    });

    expect(result.stale.map((row) => row.id)).toEqual(["hard-old"]);
    expect(result.warnings.map((row) => row.id)).toEqual(["soft-old"]);
  });

  it("warns before expiry and fails only after max age", () => {
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [
        accepted("due-soon", "hard", "2026-04-17"),
        accepted("boundary", "hard", "2026-04-03"),
        accepted("expired", "hard", "2026-04-02"),
      ],
    });

    expect(result.warnings.map((row) => row.id)).toEqual(["due-soon", "boundary"]);
    expect(result.stale.map((row) => row.id)).toEqual(["expired"]);
  });

  it("rejects impossible and future evidence dates", () => {
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [accepted("invalid", "hard", "2026-02-30"), accepted("future", "soft", "2026-08-02")],
    });

    expect(result.invalid.map((row) => [row.id, row.reason])).toEqual([["invalid", "invalid-date"]]);
    expect(result.future.map((row) => row.id)).toEqual(["future"]);
  });

  it("never treats a recent legacy source date as accepted evidence", () => {
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [
        {
          id: "legacy-import",
          class: "hard",
          lastVerified: "2026-07-31",
          verificationStatus: "unverified",
        },
      ],
    });

    expect(result.current).toEqual([]);
    expect(result.unverified.map((row) => row.id)).toEqual(["legacy-import"]);
  });
});

describe("H14: evidence bound to dossier content", () => {
  it("reports an accepted dossier as changed when its content hash differs from the evidence", () => {
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [{ ...accepted("stripe-checkout", "hard", "2026-07-31"), contentHash: `sha256:${"b".repeat(64)}` }],
    });

    expect(result.current).toEqual([]);
    expect(result.changed.map((row) => [row.id, row.reason])).toEqual([
      ["stripe-checkout", "changed-after-verification"],
    ]);
  });

  it("no longer accepts an omitted verificationStatus or accepted without an evidence record", () => {
    const { evidence: _evidence, ...noEvidence } = accepted("no-record", "soft", "2026-07-31");
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [
        { id: "omitted", class: "soft", lastVerified: "2026-07-31" },
        { ...noEvidence, evidence: null },
      ],
    });

    expect(result.current).toEqual([]);
    expect(result.invalid.map((row) => [row.id, row.reason])).toEqual([
      ["omitted", "missing-verification-status"],
      ["no-record", "missing-evidence"],
    ]);
  });

  it("requires a live level for a hard dossier and a date that matches lastVerified", () => {
    const base = accepted("resend-contact-form", "hard", "2026-07-31");
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [{ ...base, evidence: { ...base.evidence, levels: ["build", "demo"], date: "2026-07-30" } }],
    });

    expect(result.invalid).toHaveLength(1);
    expect(result.invalid[0]).toMatchObject({
      reason: "invalid-evidence",
      problems: [
        "date (2026-07-30) ska vara samma som manifestets lastVerified (2026-07-31)",
        "levels saknar live för en hard-dossier",
      ],
    });
  });

  it("hashes manifest values and shipped files, not formatting, line endings or verification fields", () => {
    const manifest = {
      id: "demo",
      files: [{ path: "components/a.tsx", role: "client" }],
      lastVerified: "2026-07-31",
      verificationStatus: "unverified",
    };
    const files: Record<string, string> = { "components/a.tsx": "export const a = 1;\n" };
    const read = (path: string) => files[path] ?? null;
    const original = computeDossierContentHash(manifest, read);

    const reordered = { verificationStatus: "accepted", lastVerified: "2026-08-01", files: manifest.files, id: "demo" };
    expect(computeDossierContentHash(reordered, read)).toBe(original);
    expect(computeDossierContentHash(manifest, () => "export const a = 1;\r\n")).toBe(original);
    expect(computeDossierContentHash(manifest, () => "export const a = 2;\n")).not.toBe(original);
    expect(computeDossierContentHash({ ...manifest, summary: "changed" }, read)).not.toBe(original);
    expect(computeDossierContentHash(manifest, () => null)).not.toBe(original);
  });
});
