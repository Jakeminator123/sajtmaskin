import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evaluateVerificationFreshness } from "./check-verification-freshness.mjs";
import {
  checkDossierEvidence,
  computeDossierContentHash,
  computeDossierContentHashFromDir,
} from "./verification-evidence.mjs";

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

  it("requires config or live for a hard dossier and a date that matches lastVerified", () => {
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
        "levels saknar config eller live för en hard-dossier",
      ],
    });
  });

  // Ägarbeslut 2026-12-10: ett hårt block bekräftas utan leverantörskonto.
  it.each([
    [["build", "demo", "config"], "build, demo och config räcker"],
    [["build", "demo", "live"], "build, demo och live räcker som förut"],
    [["build", "demo", "config", "live"], "alla fyra räcker"],
  ])("accepts a hard dossier with %j (%s)", (levels) => {
    const base = accepted("visitor-counter", "hard", "2026-07-31");
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [{ ...base, evidence: { ...base.evidence, levels } }],
    });
    expect(result.invalid).toEqual([]);
    expect(result.current.map((row) => row.id)).toEqual(["visitor-counter"]);
  });

  it.each([
    [["build", "demo"], "levels saknar config eller live för en hard-dossier"],
    [["build", "config"], "levels saknar demo för en hard-dossier"],
    [["demo", "live"], "levels saknar build för en hard-dossier"],
  ])("rejects a hard dossier with only %j", (levels, problem) => {
    const base = accepted("visitor-counter", "hard", "2026-07-31");
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [{ ...base, evidence: { ...base.evidence, levels } }],
    });
    expect(result.current).toEqual([]);
    expect(result.invalid).toHaveLength(1);
    expect(result.invalid[0]).toMatchObject({ reason: "invalid-evidence", problems: [problem] });
  });

  it("asks only build and demo of a hard dossier without env vars, and of a soft dossier", () => {
    const hard = accepted("vercel-analytics", "hard", "2026-07-31");
    const soft = accepted("qr-code", "soft", "2026-07-31");
    const twoLevels = (row: typeof hard) => ({ ...row, evidence: { ...row.evidence, levels: ["build", "demo"] } });
    const result = evaluateVerificationFreshness({
      now,
      policy,
      dossiers: [{ ...twoLevels(hard), hasEnvVars: false }, twoLevels(soft), twoLevels(accepted("stripe-checkout", "hard", "2026-07-31"))],
    });
    expect(result.current.map((row) => row.id).sort()).toEqual(["qr-code", "vercel-analytics"]);
    // A hard dossier is strict unless its manifest says it has no env vars.
    expect(result.invalid.map((row) => row.id)).toEqual(["stripe-checkout"]);
  });

  it("hashes manifest values, instructions and shipped files, not formatting, line endings or verification fields", () => {
    const manifest = {
      id: "demo",
      files: [{ path: "components/a.tsx", role: "client" }],
      lastVerified: "2026-07-31",
      verificationStatus: "unverified",
    };
    const files: Record<string, string> = {
      "instructions.md": "# When to use\nAlways.\n",
      "components/a.tsx": "export const a = 1;\n",
    };
    const read = (path: string) => files[path] ?? null;
    const readWith = (path: string, content: string | null) => (p: string) => (p === path ? content : read(p));
    const original = computeDossierContentHash(manifest, read);

    const reordered = { verificationStatus: "accepted", lastVerified: "2026-08-01", files: manifest.files, id: "demo" };
    expect(computeDossierContentHash(reordered, read)).toBe(original);
    expect(computeDossierContentHash(manifest, (p) => read(p)?.replace(/\n/g, "\r\n") ?? null)).toBe(original);
    expect(computeDossierContentHash(manifest, readWith("components/a.tsx", "export const a = 2;\n"))).not.toBe(original);
    expect(computeDossierContentHash(manifest, readWith("components/a.tsx", null))).not.toBe(original);
    expect(computeDossierContentHash(manifest, readWith("instructions.md", "# When to use\nNever.\n"))).not.toBe(original);
    expect(computeDossierContentHash(manifest, readWith("instructions.md", null))).not.toBe(original);
    expect(computeDossierContentHash({ ...manifest, summary: "changed" }, read)).not.toBe(original);
  });
});

describe("H14: validate-all evidence gate", () => {
  const ID = "demo-block";
  let root: string;
  let dir: string;

  function manifest(extra: Record<string, unknown>) {
    return {
      id: ID,
      class: "soft",
      lastVerified: "2026-07-31",
      files: [{ path: "components/demo.tsx", role: "client" }],
      ...extra,
    };
  }

  function writeEvidence(contentHash: string) {
    const evidenceDir = join(root, "data", "dossiers", "_evidence");
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(
      join(evidenceDir, `${ID}.json`),
      JSON.stringify({
        id: ID,
        date: "2026-07-31",
        commit: "54423dc72",
        contentHash,
        levels: ["build", "demo"],
        runUrl: "https://github.com/Jakeminator123/sajtmaskin/actions/runs/1",
      }),
    );
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "h14-evidence-"));
    dir = join(root, "data", "dossiers", "soft", ID);
    mkdirSync(join(dir, "components"), { recursive: true });
    writeFileSync(join(dir, "instructions.md"), "# When to use\nAlways.\n");
    writeFileSync(join(dir, "components", "demo.tsx"), "export const demo = 1;\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("fails a manifest without verificationStatus", () => {
    const result = checkDossierEvidence([{ id: ID, class: "soft", dir, manifest: manifest({}) }], root);

    expect(result.errors).toEqual([
      `soft/${ID}: verificationStatus saknas (sätt "unverified" tills ett prov har en bevispost)`,
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("fails accepted without an evidence record and lets unverified through", () => {
    const result = checkDossierEvidence(
      [
        { id: ID, class: "soft", dir, manifest: manifest({ verificationStatus: "accepted" }) },
        { id: "other", class: "soft", dir, manifest: manifest({ id: "other", verificationStatus: "unverified" }) },
      ],
      root,
    );

    expect(result.errors).toEqual([
      `soft/${ID}: "accepted" kräver data/dossiers/_evidence/${ID}.json från ett faktiskt prov`,
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("only warns when a well-formed record no longer matches the content", () => {
    const accepted = manifest({ verificationStatus: "accepted" });
    writeEvidence(computeDossierContentHashFromDir(dir, accepted));
    const rows = [{ id: ID, class: "soft" as const, dir, manifest: accepted }];

    expect(checkDossierEvidence(rows, root)).toEqual({ errors: [], warnings: [] });

    writeFileSync(join(dir, "components", "demo.tsx"), "export const demo = 2;\n");
    const changedFile = checkDossierEvidence(rows, root);
    expect(changedFile.errors).toEqual([]);
    expect(changedFile.warnings).toEqual([
      `soft/${ID}: ändrad efter provet (contentHash skiljer sig) — gör om provet eller sätt "unverified"`,
    ]);

    writeFileSync(join(dir, "components", "demo.tsx"), "export const demo = 1;\n");
    writeFileSync(join(dir, "instructions.md"), "# When to use\nNever.\n");
    expect(checkDossierEvidence(rows, root).warnings).toHaveLength(1);
  });

  it("reads envVars from the manifest: a hard dossier with keys needs config or live, one without does not", () => {
    const hardDir = join(root, "data", "dossiers", "hard", ID);
    mkdirSync(join(hardDir, "components"), { recursive: true });
    writeFileSync(join(hardDir, "instructions.md"), "# When to use\nAlways.\n");
    writeFileSync(join(hardDir, "components", "demo.tsx"), "export const demo = 1;\n");
    const withKeys = manifest({ class: "hard", verificationStatus: "accepted", envVars: [{ key: "DEMO_KEY", required: true }] });
    const withoutKeys = manifest({ class: "hard", verificationStatus: "accepted", envVars: [] });

    writeEvidence(computeDossierContentHashFromDir(hardDir, withKeys));
    expect(checkDossierEvidence([{ id: ID, class: "hard", dir: hardDir, manifest: withKeys }], root).errors).toEqual([
      `hard/${ID}: bevisposten — levels saknar config eller live för en hard-dossier`,
    ]);

    writeEvidence(computeDossierContentHashFromDir(hardDir, withoutKeys));
    expect(checkDossierEvidence([{ id: ID, class: "hard", dir: hardDir, manifest: withoutKeys }], root)).toEqual({
      errors: [],
      warnings: [],
    });
  });
});
