import { beforeEach, describe, expect, it, vi } from "vitest";
import { VersionLeaseHeldError } from "@/lib/db/version-lease-error";

// External review 2026-12-07 (P2): after a build the client fires the CSS
// autofix and the text normalisation in parallel. Both read the same files and
// write the whole set back, so the last write could bring back what the first
// one fixed, or wipe a customer edit that landed in between. This suite runs
// the REAL routes, normaliser and CSS validator against an in-memory version
// row whose `updateVersionFiles` honours `expectedFilesJson` and the lease the
// same way the Postgres implementation does (CAS miss or foreign lease on an
// existing row → VersionLeaseHeldError).
//
// The row also carries the verify verdict (verificationState, releaseState,
// verificationSummary, promotedAt, repairedFilesJson). A write resets it the
// way the Postgres implementation does: `invalidateVerification` → draft /
// pending; without it only a `repair_available` row is reset (the CASE in
// `updateVersionFiles`); every write clears the repair payload. And
// `expectedVerificationState` / `expectedReleaseState` are honoured like
// `expectedFilesJson`.

type File = { path: string; content: string; language?: string };
type WriteOptions = {
  expectedFilesJson?: string;
  invalidateVerification?: boolean;
  expectedVerificationState?: string;
  expectedReleaseState?: string;
};

const db = vi.hoisted(() => ({
  filesJson: "",
  verificationState: "pending",
  releaseState: "draft",
  verificationSummary: null as string | null,
  promotedAt: null as string | null,
  repairedFilesJson: null as string | null,
  leaseHeld: false,
  reads: 0,
  writes: [] as Array<{ filesJson: string; options?: WriteOptions }>,
  beforeWrite: null as null | (() => void),
  bothRead: null as null | Promise<void>,
  releaseBothRead: null as null | (() => void),
}));

function readRow() {
  db.reads += 1;
  if (db.reads === 2) db.releaseBothRead?.();
  return db.filesJson;
}

vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest: vi.fn(async () => ({ version: { id: "ver_1" } })),
}));
vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFilesSnapshot: vi.fn(async () => {
    const filesJson = readRow();
    return {
      files: JSON.parse(filesJson) as File[],
      filesJson,
      verificationState: db.verificationState,
      releaseState: db.releaseState,
    };
  }),
}));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  updateVersionFiles: vi.fn(async (versionId: string, filesJson: string, options?: WriteOptions) => {
    // Every first-round reader has read before anyone writes (the race).
    await db.bothRead;
    const hook = db.beforeWrite;
    db.beforeWrite = null;
    hook?.();
    if (db.leaseHeld) throw new VersionLeaseHeldError(versionId);
    if (
      (options?.expectedFilesJson != null && options.expectedFilesJson !== db.filesJson) ||
      (options?.expectedVerificationState != null &&
        options.expectedVerificationState !== db.verificationState) ||
      (options?.expectedReleaseState != null && options.expectedReleaseState !== db.releaseState)
    ) {
      // 0 rows on an existing row: Postgres classifies it as lease-blocked.
      throw new VersionLeaseHeldError(versionId);
    }
    db.filesJson = filesJson;
    db.repairedFilesJson = null;
    if (options?.invalidateVerification || db.verificationState === "repair_available") {
      db.verificationState = "pending";
      db.releaseState = "draft";
      db.verificationSummary = null;
      db.promotedAt = null;
    }
    db.writes.push({ filesJson, options });
    return true;
  }),
}));

import { POST as normalizeText } from "./route";
import { POST as validateCss } from "../validate-css/route";

const PAGE = 'export default function Page() {\n  return <p>Kontakta oss p\\u00e5 telefon</p>;\n}\n';
const CSS = ":root {\n  --accent: ;\n}\n";

function seed(files: File[], { race }: { race: boolean }) {
  db.filesJson = JSON.stringify(files);
  db.verificationState = "pending";
  db.releaseState = "draft";
  db.verificationSummary = null;
  db.promotedAt = null;
  db.repairedFilesJson = null;
  db.leaseHeld = false;
  db.reads = 0;
  db.writes = [];
  db.beforeWrite = null;
  if (race) {
    db.bothRead = new Promise<void>((resolve) => {
      db.releaseBothRead = resolve;
    });
  } else {
    db.bothRead = null;
    db.releaseBothRead = null;
  }
}

function call(post: typeof normalizeText, path: string) {
  return post(
    new Request(`http://localhost/api/engine/chats/chat_1/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ versionId: "ver_1", autoFix: true }),
    }),
    { params: Promise.resolve({ chatId: "chat_1" }) },
  );
}

function stored(path: string) {
  return (JSON.parse(db.filesJson) as File[]).find((f) => f.path === path)?.content;
}

describe("normalize-text + validate-css autofix against one version row", () => {
  beforeEach(() => vi.clearAllMocks());

  it("two simultaneous fixes both survive (the later write never restores the earlier fix)", async () => {
    seed(
      [
        { path: "app/page.tsx", content: PAGE },
        { path: "app/globals.css", content: CSS },
      ],
      { race: true },
    );

    const [normalized, css] = await Promise.all([
      call(normalizeText, "normalize-text"),
      call(validateCss, "validate-css"),
    ]);

    expect(normalized.status).toBe(200);
    expect(css.status).toBe(200);
    expect(stored("app/page.tsx")).toContain("Kontakta oss på telefon");
    expect(stored("app/globals.css")).toContain("--accent: inherit;");
  });

  it("a customer edit between read and write is kept, and the fix is re-applied on top", async () => {
    seed([{ path: "app/page.tsx", content: PAGE }], { race: false });
    db.beforeWrite = () => {
      db.filesJson = JSON.stringify([
        { path: "app/page.tsx", content: PAGE.replace("telefon", "mejl") },
      ]);
    };

    const res = await call(normalizeText, "normalize-text");

    expect(res.status).toBe(200);
    expect(stored("app/page.tsx")).toContain("Kontakta oss på mejl");
  });

  it("every fix write is bound to the files it read and invalidates the verification", async () => {
    seed(
      [
        { path: "app/page.tsx", content: PAGE },
        { path: "app/globals.css", content: CSS },
      ],
      { race: false },
    );
    const base = db.filesJson;

    expect((await call(normalizeText, "normalize-text")).status).toBe(200);
    expect(db.writes[0]?.options).toEqual({
      expectedFilesJson: base,
      expectedVerificationState: "pending",
      expectedReleaseState: "draft",
      invalidateVerification: true,
    });
    const afterNormalize = db.filesJson;
    expect((await call(validateCss, "validate-css")).status).toBe(200);
    expect(db.writes[1]?.options).toEqual({
      expectedFilesJson: afterNormalize,
      expectedVerificationState: "pending",
      expectedReleaseState: "draft",
      invalidateVerification: true,
    });
  });

  it("a held verify/repair lease answers a retryable 409 after one write, without looping", async () => {
    seed([{ path: "app/page.tsx", content: PAGE }], { race: false });
    db.leaseHeld = true;
    const before = db.filesJson;

    const res = await call(normalizeText, "normalize-text");

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "version_busy", retryable: true });
    expect(db.filesJson).toBe(before);
    expect(db.reads).toBeLessThanOrEqual(2);
  });

  // Reviewer findings: the client retries only while verify/repair holds the
  // lock, so a retry that gets through lands right after that job stamped its
  // verdict (F3 after server verify, F2 after the quality gate). The clean-up
  // is still written there — nothing on the server decodes `å` — but the
  // verdict is kept exactly as it is, never reset to draft/pending.
  const VERDICTS = {
    passed: { verdict: "passed", release: "draft", promotedAt: null },
    promoted: { verdict: "passed", release: "promoted", promotedAt: "2026-12-07T10:00:00.000Z" },
    failed: { verdict: "failed", release: "draft", promotedAt: null },
  } as const;

  function judge(name: keyof typeof VERDICTS) {
    const v = VERDICTS[name];
    db.verificationState = v.verdict;
    db.releaseState = v.release;
    db.verificationSummary = `summary:${name}`;
    db.promotedAt = v.promotedAt;
  }

  function verdictFields() {
    return {
      verificationState: db.verificationState,
      releaseState: db.releaseState,
      verificationSummary: db.verificationSummary,
      promotedAt: db.promotedAt,
    };
  }

  it.each(["passed", "promoted", "failed"] as const)(
    "lock held, then verify stamps %s and releases it: the retried clean-up is written and the verdict kept",
    async (name) => {
      seed(
        [
          { path: "app/page.tsx", content: PAGE },
          { path: "app/globals.css", content: CSS },
        ],
        { race: false },
      );
      db.verificationState = "verifying";
      db.leaseHeld = true;

      expect((await call(normalizeText, "normalize-text")).status).toBe(409);
      expect((await call(validateCss, "validate-css")).status).toBe(409);

      judge(name);
      const verdict = verdictFields();
      db.leaseHeld = false;

      const normalized = await call(normalizeText, "normalize-text");
      const css = await call(validateCss, "validate-css");

      expect(normalized.status).toBe(200);
      const normalizedBody = await normalized.json();
      expect(normalizedBody).toMatchObject({ normalized: true, changed: true, fixed: true });
      expect(normalizedBody).not.toHaveProperty("verdictKept");
      expect(css.status).toBe(200);
      const cssBody = await css.json();
      expect(cssBody).toMatchObject({ fixed: true });
      expect(cssBody).not.toHaveProperty("verdictKept");
      expect(stored("app/page.tsx")).toContain("Kontakta oss på telefon");
      expect(stored("app/globals.css")).toContain("--accent: inherit;");
      expect(verdictFields()).toEqual(verdict);
      expect(db.writes).toHaveLength(2);
      for (const write of db.writes) {
        expect(write.options).toMatchObject({
          expectedVerificationState: verdict.verificationState,
          expectedReleaseState: verdict.releaseState,
        });
        expect(write.options).not.toHaveProperty("invalidateVerification");
      }
    },
  );

  it.each([
    { verdict: "repair_available", repaired: '[{"path":"app/page.tsx"}]' },
    { verdict: "superseded", repaired: null },
  ])(
    "$verdict: nothing is written and a pending repair offer survives",
    async ({ verdict, repaired }) => {
      seed(
        [
          { path: "app/page.tsx", content: PAGE },
          { path: "app/globals.css", content: CSS },
        ],
        { race: false },
      );
      db.verificationState = verdict;
      db.verificationSummary = "Server repair completed. Waiting for acceptance.";
      db.repairedFilesJson = repaired;
      const before = db.filesJson;

      const normalized = await call(normalizeText, "normalize-text");
      const css = await call(validateCss, "validate-css");

      expect(normalized.status).toBe(200);
      expect(await normalized.json()).toMatchObject({ normalized: true, verdictKept: true });
      expect(css.status).toBe(200);
      expect(await css.json()).toMatchObject({ fixed: false, verdictKept: true });
      expect(db.writes).toHaveLength(0);
      expect(db.filesJson).toBe(before);
      expect(db.verificationState).toBe(verdict);
      expect(db.releaseState).toBe("draft");
      expect(db.verificationSummary).toBe("Server repair completed. Waiting for acceptance.");
      expect(db.repairedFilesJson).toBe(repaired);
    },
  );

  it("verify stamping its verdict between the read and the write: verdict not overwritten, clean-up applied on top", async () => {
    seed([{ path: "app/page.tsx", content: PAGE }], { race: false });
    db.verificationState = "verifying";
    db.beforeWrite = () => judge("promoted");

    const res = await call(normalizeText, "normalize-text");

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ fixed: true });
    expect(body).not.toHaveProperty("verdictKept");
    expect(stored("app/page.tsx")).toContain("Kontakta oss på telefon");
    expect(verdictFields()).toEqual({
      verificationState: "passed",
      releaseState: "promoted",
      verificationSummary: "summary:promoted",
      promotedAt: VERDICTS.promoted.promotedAt,
    });
    expect(db.writes).toHaveLength(1);
    expect(db.writes[0]?.options).toEqual({
      expectedFilesJson: expect.any(String),
      expectedVerificationState: "passed",
      expectedReleaseState: "promoted",
    });
  });

  it("a customer edit between read and write on a judged version is kept, the clean-up reapplied and the verdict kept", async () => {
    seed([{ path: "app/page.tsx", content: PAGE }], { race: false });
    judge("passed");
    const verdict = verdictFields();
    db.beforeWrite = () => {
      db.filesJson = JSON.stringify([
        { path: "app/page.tsx", content: PAGE.replace("telefon", "mejl") },
      ]);
    };

    const res = await call(normalizeText, "normalize-text");

    expect(res.status).toBe(200);
    expect(stored("app/page.tsx")).toContain("Kontakta oss på mejl");
    expect(verdictFields()).toEqual(verdict);
  });

  it("two simultaneous clean-ups on a judged version both survive and keep the verdict", async () => {
    seed(
      [
        { path: "app/page.tsx", content: PAGE },
        { path: "app/globals.css", content: CSS },
      ],
      { race: true },
    );
    judge("failed");
    const verdict = verdictFields();

    const [normalized, css] = await Promise.all([
      call(normalizeText, "normalize-text"),
      call(validateCss, "validate-css"),
    ]);

    expect(normalized.status).toBe(200);
    expect(css.status).toBe(200);
    expect(stored("app/page.tsx")).toContain("Kontakta oss på telefon");
    expect(stored("app/globals.css")).toContain("--accent: inherit;");
    expect(verdictFields()).toEqual(verdict);
  });
});
