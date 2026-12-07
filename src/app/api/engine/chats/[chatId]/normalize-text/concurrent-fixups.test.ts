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
// repairedFilesJson). A write with `invalidateVerification` resets it the way
// the Postgres implementation does, and `expectedVerificationState` /
// `expectedReleaseState` are honoured like `expectedFilesJson`.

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
    if (options?.invalidateVerification) {
      db.verificationState = "pending";
      db.releaseState = "draft";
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

  // Reviewer finding: the client retries only while verify/repair holds the
  // lock, so a retry that gets through lands right after that job stamped its
  // verdict. A cosmetic machine fix must never reset that verdict.
  it.each([
    { verdict: "passed", release: "promoted", repaired: null },
    { verdict: "failed", release: "draft", repaired: null },
    { verdict: "repair_available", release: "draft", repaired: '[{"path":"app/page.tsx"}]' },
  ])(
    "lock held, then verify stamps $verdict and releases it: the retried fix keeps the verdict",
    async ({ verdict, release, repaired }) => {
      seed(
        [
          { path: "app/page.tsx", content: PAGE },
          { path: "app/globals.css", content: CSS },
        ],
        { race: false },
      );
      db.verificationState = "verifying";
      db.leaseHeld = true;
      const before = db.filesJson;

      expect((await call(normalizeText, "normalize-text")).status).toBe(409);
      expect((await call(validateCss, "validate-css")).status).toBe(409);

      db.verificationState = verdict;
      db.releaseState = release;
      db.repairedFilesJson = repaired;
      db.leaseHeld = false;

      const normalized = await call(normalizeText, "normalize-text");
      const css = await call(validateCss, "validate-css");

      expect(normalized.status).toBe(200);
      expect(await normalized.json()).toMatchObject({ normalized: true, verdictKept: true });
      expect(css.status).toBe(200);
      expect(await css.json()).toMatchObject({ fixed: false, verdictKept: true });
      expect(db.writes).toHaveLength(0);
      expect(db.filesJson).toBe(before);
      expect(db.verificationState).toBe(verdict);
      expect(db.releaseState).toBe(release);
      expect(db.repairedFilesJson).toBe(repaired);
    },
  );

  it("verify stamping its verdict between the read and the write keeps the verdict", async () => {
    seed([{ path: "app/page.tsx", content: PAGE }], { race: false });
    db.verificationState = "verifying";
    const before = db.filesJson;
    db.beforeWrite = () => {
      db.verificationState = "passed";
      db.releaseState = "promoted";
    };

    const res = await call(normalizeText, "normalize-text");

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ verdictKept: true });
    expect(db.writes).toHaveLength(0);
    expect(db.filesJson).toBe(before);
    expect(db.verificationState).toBe("passed");
    expect(db.releaseState).toBe("promoted");
  });
});
