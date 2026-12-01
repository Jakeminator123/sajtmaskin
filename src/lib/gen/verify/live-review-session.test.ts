import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ dbConfigured: false, db: {} }));
vi.mock("@/lib/db/services/live-review-grants", () => ({
  readLiveReviewGrant: vi.fn(),
  writeLiveReviewGrant: vi.fn(),
}));
vi.mock("@/lib/db/services/live-review-runs", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/services/live-review-runs")>(),
  claimLiveReviewRun: vi.fn(),
  completeLiveReviewRun: vi.fn(),
  abandonLiveReviewRun: vi.fn(),
  beginPaidLiveReviewAttempt: vi.fn(),
  deletePreviousLiveReviewBlobs: vi.fn(),
  deleteLiveReviewScreenshotUrls: vi.fn(),
  purgeExpiredLiveReviewBlobs: vi.fn(),
  waitForLiveReviewRun: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ OPENCLAW: { editEnabled: true } }));

import { LIVE_REVIEW_MAX_MODEL_ATTEMPTS, skippedLiveReviewResult } from "./live-review-claim";
import { beginLiveReviewSession, finishLiveReviewSession, type LiveReviewSession } from "./live-review-session";
import type { ClaimedLiveReview, LiveReviewHeldContext } from "@/lib/db/services/live-review-runs";
import { PILOT_EVIDENCE_REVISION, type LiveReviewResult } from "./live-review-types";
import type { DesignPlan } from "@/lib/builder/design-plan";

const FUTURE = Date.now() + 900_000;
const GRANT = { powersOn: true, granted: ["live_review"] as const };
const HELD = { chatId: "chat_1", versionId: "v1", filesRevision: "rev_a", holderRunId: "holder_1" };
type AcquiredLiveReview = Extract<ClaimedLiveReview, { kind: "acquired" }>;

const completed: LiveReviewResult = {
  status: "completed",
  decision: {
    verdict: "pass",
    confidence: 0.9,
    rationale: "ok",
    reasoning: "",
    issues: [],
  },
  durationMs: 4,
  modelId: "gpt-5.6-terra",
};

function acquired(
  overrides: { row?: Partial<AcquiredLiveReview["row"]> } = {},
): AcquiredLiveReview {
  return {
    kind: "acquired",
    row: {
      id: "lr_1",
      chatId: "chat_1",
      versionId: "v1",
      filesRevision: "rev_a",
      userId: "user_1",
      status: "running",
      skipReason: null,
      result: null,
      desktopUrl: null,
      mobileUrl: null,
      desktopBlobPath: null,
      mobileBlobPath: null,
      modelAttempts: 0,
      claimedAt: new Date(),
      completedAt: null,
      expiresAt: new Date(),
      ...(overrides.row ?? {}),
    },
  };
}

describe("beginLiveReviewSession", () => {
  it("preserves explicit held context for the later atomic model reservation", async () => {
    const session = await beginLiveReviewSession({
        deadlineAt: FUTURE,
      chatId: "chat_1", versionId: "v1", filesRevision: "rev_a", userId: "user_1", grant: GRANT, held: HELD,
    }, { flagEnabled: true, editEnabled: true, claimRun: async () => acquired(), purgeExpired: async () => 0 });
    expect(session.held).toBe(HELD);
    expect(session.captureEnabled).toBe(true);
  });

  it.each([undefined, null, {}, { ...HELD, holderRunId: " " }, { ...HELD, versionId: "other" }, { ...HELD, filesRevision: "rev_b" }])(
    "rejects malformed/mismatched explicit held context (%j) before a claim or capture", async (held) => {
      const claimRun = vi.fn();
      const session = await beginLiveReviewSession({
        deadlineAt: FUTURE,
        chatId: "chat_1", versionId: "v1", filesRevision: "rev_a", userId: "user_1", grant: GRANT,
        held: held as LiveReviewHeldContext,
      }, { flagEnabled: true, editEnabled: true, claimRun });
      expect(session.captureEnabled).toBe(false);
      expect(session.earlyResult).toEqual(skippedLiveReviewResult("preview_superseded"));
      expect(Object.prototype.hasOwnProperty.call(session, "held")).toBe(true);
      expect(claimRun).not.toHaveBeenCalled();
    },
  );
  it("flagga av: ingen capture, ingen claim", async () => {
    const claimRun = vi.fn();
    const session = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
        grant: GRANT,
      },
      { flagEnabled: false, editEnabled: true, claimRun },
    );
    expect(session.captureEnabled).toBe(false);
    expect(session.allowed).toBe(false);
    expect(session.earlyResult).toEqual(skippedLiveReviewResult("flag_off"));
    expect(claimRun).not.toHaveBeenCalled();
  });

  it("grant av: ingen capture, ingen claim", async () => {
    const claimRun = vi.fn();
    const session = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
        grant: null,
      },
      { flagEnabled: true, editEnabled: true, claimRun },
    );
    expect(session.allowed).toBe(false);
    expect(session.earlyResult).toEqual(skippedLiveReviewResult("grant_off"));
    expect(claimRun).not.toHaveBeenCalled();
  });

  it("auto-grant startar review utan en persistad chattgrant", async () => {
    const claimRun = vi.fn(async () => acquired());
    const readGrant = vi.fn();
    const session = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
      },
      {
        flagEnabled: true,
        editEnabled: true,
        autoGrantEnabled: true,
        readGrant,
        claimRun,
      },
    );
    expect(session.captureEnabled).toBe(true);
    expect(session.allowed).toBe(true);
    expect(session.pilotGranted).toBe(false);
    expect(session.claim?.kind).toBe("acquired");
    expect(readGrant).not.toHaveBeenCalled();
    expect(claimRun).toHaveBeenCalledTimes(1);
  });

  it.each([null, { powersOn: false, granted: ["live_review"] as const }, GRANT])(
    "keeps routine auto-grant and requires the approved pilot chat's persisted grant (%j)",
    async (grant) => {
      const readGrant = vi.fn(async () => grant);
      const session = await beginLiveReviewSession({
        ...HELD, filesRevision: "rev_a", userId: "user_1", held: HELD, deadlineAt: FUTURE, pilotRequested: true,
      }, {
        flagEnabled: true, editEnabled: true, autoGrantEnabled: true, readGrant,
        claimRun: async () => acquired(),
      });
      expect(readGrant).toHaveBeenCalledWith(HELD.chatId);
      expect(session.allowed).toBe(true);
      expect(session.captureEnabled).toBe(true);
      expect(session.pilotGranted).toBe(grant?.powersOn === true);
    },
  );

  it("förfalskad grant i request räknas inte — bara persistad grant", async () => {
    const session = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
        grant: null,
      },
      { flagEnabled: true, editEnabled: true, claimRun: vi.fn() },
    );
    expect(session.earlyResult).toEqual(skippedLiveReviewResult("grant_off"));
  });

  it("OC_EDIT av: edit_off även med persistad grant", async () => {
    const session = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
        grant: GRANT,
      },
      { flagEnabled: true, editEnabled: false, claimRun: vi.fn() },
    );
    expect(session.earlyResult).toEqual(skippedLiveReviewResult("edit_off"));
  });

  it("saknad filesRevision är fail-closed", async () => {
    const claimRun = vi.fn();
    const session = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "  ",
        userId: "user_1",
        grant: GRANT,
      },
      { flagEnabled: true, editEnabled: true, claimRun },
    );
    expect(session.earlyResult).toEqual(skippedLiveReviewResult("missing_revision"));
    expect(claimRun).not.toHaveBeenCalled();
  });

  it("cache och in-flight stänger av ny capture", async () => {
    const cached = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
        grant: GRANT,
      },
      {
        flagEnabled: true,
        editEnabled: true,
        claimRun: async () => ({ kind: "cached", result: completed, row: acquired().row }),
      },
    );
    expect(cached.captureEnabled).toBe(false);
    expect(cached.earlyResult).toEqual(completed);

    const busy = await beginLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
        grant: GRANT,
      },
      {
        flagEnabled: true,
        editEnabled: true,
        claimRun: async () => ({ kind: "in_flight", row: acquired().row }),
      },
    );
    expect(busy.captureEnabled).toBe(false);
    expect(busy.claim?.kind).toBe("in_flight");
  });

  it("ny filesRevision får en ny claim", async () => {
    const claimRun = vi.fn(async (input: { filesRevision: string }) => {
      expect(input.filesRevision).toBe("rev_b");
      return acquired();
    });
    const session = await beginLiveReviewSession(
      {
        held: { ...HELD, filesRevision: "rev_b" }, deadlineAt: FUTURE,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_b",
        userId: "user_1",
        grant: GRANT,
      },
      { flagEnabled: true, editEnabled: true, claimRun },
    );
    expect(session.captureEnabled).toBe(true);
    expect(claimRun).toHaveBeenCalledTimes(1);
  });
});

describe("finishLiveReviewSession", () => {
  const heldSession = (): LiveReviewSession => ({
        deadlineAt: FUTURE,
    captureEnabled: true, allowed: true, pilotGranted: true, claim: acquired(), earlyResult: null,
    chatId: HELD.chatId, versionId: HELD.versionId, filesRevision: HELD.filesRevision, userId: "user_1", held: HELD,
  });
  const heldInput = { skipped: false, findings: [], screenshots: null, domSummary: null,
    filesJson: "[]", userRequest: "x", briefSummary: "" };

  it("reports incomplete pilot evidence without reserving a paid attempt", async () => {
    const designPlan: DesignPlan = {
      revision: "a".repeat(64), origin: "customer", composition: null, routes: ["/besok"],
      site: null, primaryAction: null, sectionDecisions: [], excludedCapabilities: [], assets: [],
    };
    const screenshots = { desktopUrl: "https://example.test/desktop.jpg", mobileUrl: null };
    const beginPaidAttempt = vi.fn();
    const attachReview = vi.fn();
    const abandonRun = vi.fn();
    const deleteScreenshotUrls = vi.fn();
    await expect(finishLiveReviewSession(heldSession(), {
      ...heldInput, screenshots, designPlan, pilot: { route: "/besok", functionStatus: "passed" },
    }, { beginPaidAttempt, attachReview, abandonRun, deleteScreenshotUrls })).resolves.toMatchObject({
      status: "skipped", reason: "pilot_incomplete_views",
      pilot: { route: "/besok", functionStatus: "passed", designStatus: "unverified", viewports: ["desktop"] },
    });
    expect(beginPaidAttempt).not.toHaveBeenCalled();
    expect(attachReview).not.toHaveBeenCalled();
    expect(abandonRun).toHaveBeenCalledOnce();
    expect(deleteScreenshotUrls).toHaveBeenCalledWith(screenshots);
  });

  it.each([undefined, 1, PILOT_EVIDENCE_REVISION] as const)("refreshes the function verdict when using cached design (%s)", async (evidenceRevision) => {
    const designPlan: DesignPlan = {
      revision: "a".repeat(64), origin: "customer", composition: null, routes: ["/besok"],
      site: null, primaryAction: null, sectionDecisions: [], excludedCapabilities: [], assets: [],
    };
    const cached: LiveReviewResult = {
      ...completed,
      screenshots: { desktopUrl: "https://example.test/desktop.jpg", mobileUrl: "https://example.test/mobile.jpg" },
      pilot: { evidenceRevision, route: "/besok", designRevision: designPlan.revision,
        functionStatus: "passed", designStatus: "passed", viewports: ["desktop", "mobile"] },
    };
    const beginPaidAttempt = vi.fn();
    const result = await finishLiveReviewSession({ ...heldSession(), earlyResult: cached }, {
      ...heldInput, designPlan, pilot: { route: "/besok", functionStatus: "mismatch" },
    }, { beginPaidAttempt });
    if (evidenceRevision === PILOT_EVIDENCE_REVISION) {
      expect(result).toMatchObject({
        status: "completed", decision: { verdict: "advisory" },
        pilot: { functionStatus: "mismatch", designStatus: "passed" },
      });
    } else {
      expect(result).toMatchObject({
        status: "skipped", reason: "pilot_incomplete_views",
        pilot: { functionStatus: "mismatch", designStatus: "unverified", viewports: [] },
      });
    }
    expect(beginPaidAttempt).not.toHaveBeenCalled();
  });

  it("passes the exact versionsholder to reservation before starting the critic", async () => {
    const session = heldSession();
    const beginPaidAttempt = vi.fn(async () => 1);
    const attachReview = vi.fn(async () => completed);
    await expect(finishLiveReviewSession(session, heldInput, {
      beginPaidAttempt, attachReview, completeRun: async () => true, deletePreviousBlobs: async () => 0,
    })).resolves.toEqual(completed);
    expect(beginPaidAttempt).toHaveBeenCalledWith({
      id: session.claim!.row.id, claimedAt: session.claim!.row.claimedAt, held: HELD, deadlineAt: FUTURE,
    });
    expect(beginPaidAttempt.mock.invocationCallOrder[0]).toBeLessThan(attachReview.mock.invocationCallOrder[0]);
    expect(attachReview).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, {}, { ...HELD, holderRunId: "" }, { ...HELD, chatId: "other" }, { ...HELD, filesRevision: "rev_b" }])(
    "never falls back to an unheld reservation for malformed explicit context (%j)", async (held) => {
      const beginPaidAttempt = vi.fn(async () => 1);
      const attachReview = vi.fn();
      const abandonRun = vi.fn();
      await expect(finishLiveReviewSession({ ...heldSession(), held: held as LiveReviewHeldContext }, heldInput, {
        beginPaidAttempt, attachReview, abandonRun, deleteScreenshotUrls: async () => {},
      })).resolves.toEqual(skippedLiveReviewResult("preview_superseded"));
      expect(beginPaidAttempt).not.toHaveBeenCalled();
      expect(attachReview).not.toHaveBeenCalled();
      expect(abandonRun).not.toHaveBeenCalled();
    },
  );

  it.each([1, 2])("requires a separate durable slot for fallback with first reservation %i", async (first) => {
    const beginPaidAttempt = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(2);
    const completeRun = vi.fn(async () => true);
    await finishLiveReviewSession(heldSession(), heldInput, {
      beginPaidAttempt, completeRun, deletePreviousBlobs: async () => 0,
      attachReview: async ({ reserveFallback }) => {
        const reason = await reserveFallback!();
        expect(reason).toBe(first === 1 ? null : "cost_capped");
        return reason ? skippedLiveReviewResult(reason) : completed;
      },
    });
    expect(beginPaidAttempt).toHaveBeenCalledTimes(first === 1 ? 2 : 1);
    expect(completeRun).toHaveBeenCalledWith(expect.objectContaining({ modelAttempts: 2 }));
  });

  it("rejects a mismatched LR claim even when session and held target agree", async () => {
    const beginPaidAttempt = vi.fn(async () => 1);
    const attachReview = vi.fn();
    await expect(finishLiveReviewSession({ ...heldSession(), claim: acquired({ row: { filesRevision: "rev_b" } }) }, heldInput, {
      beginPaidAttempt, attachReview, deleteScreenshotUrls: async () => {},
    })).resolves.toEqual(skippedLiveReviewResult("preview_superseded"));
    expect(beginPaidAttempt).not.toHaveBeenCalled();
    expect(attachReview).not.toHaveBeenCalled();
  });

  it("keeps the existing cap and does not buy a model for an already capped held claim", async () => {
    const beginPaidAttempt = vi.fn();
    const attachReview = vi.fn();
    await expect(finishLiveReviewSession({ ...heldSession(), claim: acquired({ row: { modelAttempts: LIVE_REVIEW_MAX_MODEL_ATTEMPTS } }) }, heldInput, {
      beginPaidAttempt, attachReview, completeRun: async () => true,
    })).resolves.toEqual(skippedLiveReviewResult("cost_capped"));
    expect(beginPaidAttempt).not.toHaveBeenCalled();
    expect(attachReview).not.toHaveBeenCalled();
  });

  it("does not refund a held reservation when the critic subsequently returns a nonpaid skip", async () => {
    const beginPaidAttempt = vi.fn(async () => 1);
    const abandonRun = vi.fn();
    const completeRun = vi.fn();
    await expect(finishLiveReviewSession(heldSession(), { ...heldInput, skipped: true }, {
      beginPaidAttempt, abandonRun, completeRun, deleteScreenshotUrls: async () => {},
      attachReview: async () => skippedLiveReviewResult("postcheck_skipped"),
    })).resolves.toEqual(skippedLiveReviewResult("postcheck_skipped"));
    expect(beginPaidAttempt).toHaveBeenCalledTimes(1);
    expect(abandonRun).not.toHaveBeenCalled();
    expect(completeRun).not.toHaveBeenCalled();
  });
  it("cache och cost-cap returnerar hydrerat resultat utan capture eller critic", async () => {
    const hydrated: LiveReviewResult = {
      ...completed,
      screenshots: {
        desktopUrl: "https://blob.example/cached-desktop.jpg",
        mobileUrl: null,
      },
    };

    for (const kind of ["cached", "cost_capped"] as const) {
      const attachReview = vi.fn();
      const session = await beginLiveReviewSession(
        {
        held: HELD, deadlineAt: FUTURE,
          chatId: "chat_1",
          versionId: "v1",
          filesRevision: "rev_a",
          userId: "user_1",
          grant: GRANT,
        },
        {
          flagEnabled: true,
          editEnabled: true,
          claimRun: async () => ({ kind, result: hydrated, row: acquired().row }),
        },
      );

      expect(session.captureEnabled).toBe(false);
      await expect(
        finishLiveReviewSession(
          session,
          {
            skipped: false,
            findings: [],
            screenshots: null,
            domSummary: null,
            filesJson: "[]",
            userRequest: "x",
            briefSummary: "",
          },
          { attachReview },
        ),
      ).resolves.toEqual(hydrated);
      expect(attachReview).not.toHaveBeenCalled();
    }
  });

  it("in-flight väntar och startar inte ny review", async () => {
    const attachReview = vi.fn();
    const waitForRun = vi.fn(async () => completed);
    const result = await finishLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        captureEnabled: false,
        allowed: true,
        claim: { kind: "in_flight", row: acquired().row },
        earlyResult: null,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
      },
      {
        skipped: false,
        findings: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        domSummary: null,
        filesJson: "[]",
        userRequest: "x",
        briefSummary: "",
      },
      { attachReview, waitForRun },
    );
    expect(result).toEqual(completed);
    expect(attachReview).not.toHaveBeenCalled();
    expect(waitForRun).toHaveBeenCalled();
  });

  it("raderar föregående Blob efter lyckad review", async () => {
    const deletePreviousBlobs = vi.fn(async () => 1);
    const completeRun = vi.fn(async () => true);
    const beginPaidAttempt = vi.fn(async () => 1);
    const result = await finishLiveReviewSession(
      {
        held: { ...HELD, filesRevision: "rev_b" }, deadlineAt: FUTURE,
        captureEnabled: true,
        allowed: true,
        claim: acquired({ row: { filesRevision: "rev_b" } }),
        earlyResult: null,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_b",
        userId: "user_1",
      },
      {
        skipped: false,
        findings: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        domSummary: null,
        filesJson: "[]",
        userRequest: "x",
        briefSummary: "",
      },
      {
        attachReview: async () => completed,
        completeRun,
        beginPaidAttempt,
        deletePreviousBlobs,
      },
    );
    expect(result.status).toBe("completed");
    expect(deletePreviousBlobs).toHaveBeenCalledWith({
      chatId: "chat_1",
      keepVersionId: "v1",
      keepFilesRevision: "rev_b",
    });
    expect(completeRun).toHaveBeenCalled();
  });

  it("låter inte en långsam critic för N committa eller radera N+1-blobs", async () => {
    let resolveCritic!: (result: LiveReviewResult) => void;
    const critic = new Promise<LiveReviewResult>((resolve) => {
      resolveCritic = resolve;
    });
    let targetCurrent = true;
    const attachReview = vi.fn(async () => critic);
    const completeRun = vi.fn(async () => true);
    const deletePreviousBlobs = vi.fn(async () => 1);
    const deleteScreenshotUrls = vi.fn(async () => {});
    const abandonRun = vi.fn(async () => {});
    const isTargetCurrent = vi.fn(async () => targetCurrent);
    const nScreenshots = {
      desktopUrl: "https://blob.example/n-desktop.jpg",
      mobileUrl: null,
    };

    const finishingN = finishLiveReviewSession(
      {
        held: { ...HELD, filesRevision: "rev_n" }, deadlineAt: FUTURE,
        captureEnabled: true,
        allowed: true,
        claim: acquired({ row: { filesRevision: "rev_n" } }),
        earlyResult: null,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_n",
        userId: "user_1",
      },
      {
        skipped: false,
        findings: [],
        screenshots: nScreenshots,
        domSummary: null,
        filesJson: "[]",
        userRequest: "x",
        briefSummary: "",
        isTargetCurrent,
      },
      {
        attachReview,
        beginPaidAttempt: async () => 1,
        completeRun,
        deletePreviousBlobs,
        deleteScreenshotUrls,
        abandonRun,
      },
    );

    await vi.waitFor(() => expect(attachReview).toHaveBeenCalledTimes(1));
    // N+1 commits while N's critic is still running.
    targetCurrent = false;
    resolveCritic(completed);
    const result = await finishingN;

    expect(result).toEqual(skippedLiveReviewResult("preview_superseded"));
    expect(completeRun).not.toHaveBeenCalled();
    expect(deletePreviousBlobs).not.toHaveBeenCalled();
    expect(deleteScreenshotUrls).toHaveBeenCalledWith(nScreenshots);
    expect(deleteScreenshotUrls).not.toHaveBeenCalledWith(
      expect.objectContaining({ desktopUrl: "https://blob.example/n-plus-1.jpg" }),
    );
    expect(abandonRun).not.toHaveBeenCalled();
  });

  it("raderar inte N+1-blobs när målet supersedas direkt efter N:s complete", async () => {
    let targetCurrent = true;
    const deletePreviousBlobs = vi.fn(async () => 1);
    const isTargetCurrent = vi.fn(async () => targetCurrent);
    const completeRun = vi.fn(async () => {
      // Deterministisk modell av N+1 som blir aktivt precis efter att N:s rad
      // har slutförts men innan den supersederande blob-städningen börjar.
      targetCurrent = false;
      return true;
    });

    const result = await finishLiveReviewSession(
      {
        held: { ...HELD, filesRevision: "rev_n" }, deadlineAt: FUTURE,
        captureEnabled: true,
        allowed: true,
        claim: acquired({ row: { filesRevision: "rev_n" } }),
        earlyResult: null,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_n",
        userId: "user_1",
      },
      {
        skipped: false,
        findings: [],
        screenshots: { desktopUrl: "https://blob.example/n.jpg", mobileUrl: null },
        domSummary: null,
        filesJson: "[]",
        userRequest: "x",
        briefSummary: "",
        isTargetCurrent,
      },
      {
        attachReview: async () => completed,
        beginPaidAttempt: async () => 1,
        completeRun,
        deletePreviousBlobs,
      },
    );

    expect(result).toEqual(skippedLiveReviewResult("preview_superseded"));
    expect(completeRun).toHaveBeenCalledTimes(1);
    expect(deletePreviousBlobs).not.toHaveBeenCalled();
  });

  it.each(["false", "throw"] as const)("bevarar reservationen när complete misslyckas med %s", async (failure) => {
    const deletePreviousBlobs = vi.fn(async () => 1);
    const abandonRun = vi.fn(async () => {});
    const deleteScreenshotUrls = vi.fn(async () => {});
    const result = await finishLiveReviewSession(
      {
        held: { ...HELD, filesRevision: "rev_b" }, deadlineAt: FUTURE,
        captureEnabled: true,
        allowed: true,
        claim: acquired({ row: { filesRevision: "rev_b" } }),
        earlyResult: null,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_b",
        userId: "user_1",
      },
      {
        skipped: false,
        findings: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        domSummary: null,
        filesJson: "[]",
        userRequest: "x",
        briefSummary: "",
      },
      {
        attachReview: async () => completed,
        beginPaidAttempt: async () => 1,
        completeRun: async () => {
          if (failure === "throw") throw new Error("offline persistence failure");
          return false;
        },
        deletePreviousBlobs,
        abandonRun,
        deleteScreenshotUrls,
      },
    );
    expect(result.status).toBe("completed");
    expect(deletePreviousBlobs).not.toHaveBeenCalled();
    expect(abandonRun).not.toHaveBeenCalled();
    expect(deleteScreenshotUrls).toHaveBeenCalled();
  });

  it("raderar egna JPEG men behåller reservationen även vid ett skipped-resultat", async () => {
    const deleteScreenshotUrls = vi.fn(async () => {});
    const abandonRun = vi.fn(async () => {});
    const screenshots = {
      desktopUrl: "https://blob.example/d.jpg",
      mobileUrl: "https://blob.example/m.jpg",
    };
    const result = await finishLiveReviewSession(
      {
        held: { ...HELD, filesRevision: "rev_b" }, deadlineAt: FUTURE,
        captureEnabled: true,
        allowed: true,
        claim: acquired({ row: { filesRevision: "rev_b" } }),
        earlyResult: null,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_b",
        userId: "user_1",
      },
      {
        skipped: true,
        findings: [],
        screenshots,
        domSummary: null,
        filesJson: "[]",
        userRequest: "x",
        briefSummary: "",
      },
      {
        attachReview: async () => skippedLiveReviewResult("postcheck_skipped"),
        beginPaidAttempt: async () => 1,
        deleteScreenshotUrls,
        abandonRun,
      },
    );
    expect(result).toEqual(skippedLiveReviewResult("postcheck_skipped"));
    expect(deleteScreenshotUrls).toHaveBeenCalledWith(screenshots);
    expect(abandonRun).not.toHaveBeenCalled();
  });

  it("startar inte critic om leasen redan tagits över", async () => {
    const attachReview = vi.fn();
    const waitForRun = vi.fn(async () => completed);
    const deleteScreenshotUrls = vi.fn(async () => {});
    const screenshots = { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null };
    const result = await finishLiveReviewSession(
      {
        held: HELD, deadlineAt: FUTURE,
        captureEnabled: true,
        allowed: true,
        claim: acquired(),
        earlyResult: null,
        chatId: "chat_1",
        versionId: "v1",
        filesRevision: "rev_a",
        userId: "user_1",
      },
      {
        skipped: false,
        findings: [],
        screenshots,
        domSummary: null,
        filesJson: "[]",
        userRequest: "x",
        briefSummary: "",
      },
      {
        beginPaidAttempt: async () => null,
        attachReview,
        waitForRun,
        deleteScreenshotUrls,
      },
    );
    expect(result).toEqual(completed);
    expect(attachReview).not.toHaveBeenCalled();
    expect(waitForRun).toHaveBeenCalled();
    expect(deleteScreenshotUrls).toHaveBeenCalledWith(screenshots);
  });
});

describe("LiveReview reservation survives handler restart", () => {
  const input = {
    skipped: false, findings: [],
    screenshots: { desktopUrl: "https://blob.example/current.jpg", mobileUrl: null },
    domSummary: null, filesJson: "[]", userRequest: "x", briefSummary: "",
  };
  const session = (modelAttempts: number) => ({
        held: HELD, deadlineAt: FUTURE,
    captureEnabled: true, allowed: true, claim: acquired({ row: { modelAttempts } }),
    earlyResult: null, chatId: "chat_1", versionId: "v1", filesRevision: "rev_a", userId: "user_1",
  });

  it("allows only the remaining slot after failed completion and then caps a restarted handler", async () => {
    let reserved = 0;
    const beginPaidAttempt = vi.fn(async () => reserved < 2 ? ++reserved : null);
    const attachReview = vi.fn(async () => completed);
    const completeRun = vi.fn(async () => false);
    // A destructive abandon would reproduce the bug by reopening all slots.
    const abandonRun = vi.fn(async () => { reserved = 0; });
    const deps = { beginPaidAttempt, attachReview, completeRun, abandonRun, deleteScreenshotUrls: vi.fn(async () => {}) };

    await finishLiveReviewSession(session(reserved), input, deps);
    expect(reserved).toBe(1);
    await finishLiveReviewSession(session(reserved), input, deps);
    expect(reserved).toBe(2);
    const capped = await finishLiveReviewSession(session(reserved), input, deps);
    expect(capped).toEqual(skippedLiveReviewResult("cost_capped"));
    expect(attachReview).toHaveBeenCalledTimes(2);
    expect(beginPaidAttempt).toHaveBeenCalledTimes(2);
    expect(abandonRun).not.toHaveBeenCalled();
  });

  it.each([0, 1])("abandons a superseded pre-call claim only when its prior reserved count is zero (%s)", async (reserved) => {
    const abandonRun = vi.fn(async () => {});
    const beginPaidAttempt = vi.fn();
    const attachReview = vi.fn();
    const deleteScreenshotUrls = vi.fn(async () => {});
    const result = await finishLiveReviewSession(session(reserved), { ...input, isTargetCurrent: async () => false }, {
      abandonRun, beginPaidAttempt, attachReview, deleteScreenshotUrls,
    });
    expect(result).toEqual(skippedLiveReviewResult("preview_superseded"));
    expect(abandonRun).toHaveBeenCalledTimes(reserved === 0 ? 1 : 0);
    expect(deleteScreenshotUrls).toHaveBeenCalledWith(input.screenshots);
    expect(beginPaidAttempt).not.toHaveBeenCalled();
    expect(attachReview).not.toHaveBeenCalled();
  });

  it("does not start a critic after a thrown reservation failure", async () => {
    const attachReview = vi.fn();
    const abandonRun = vi.fn();
    await expect(finishLiveReviewSession(session(0), input, {
      beginPaidAttempt: vi.fn(async () => { throw new Error("reservation unavailable"); }),
      attachReview, abandonRun,
    })).rejects.toThrow("reservation unavailable");
    expect(attachReview).not.toHaveBeenCalled();
    expect(abandonRun).not.toHaveBeenCalled();
  });
});
