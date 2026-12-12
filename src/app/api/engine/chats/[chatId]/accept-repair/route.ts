import { NextResponse } from "next/server";
import { z } from "zod";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import {
  acceptRepair,
  getLatestVersion,
  hasActiveVersionLease,
} from "@/lib/db/chat-repository-pg";
import { createEngineVersionErrorLogs } from "@/lib/db/services/version-errors";
import { settleGenerationBillingAfterVerification } from "@/lib/db/services/generation-billing";
import { previewUrlField } from "@/lib/api/preview-url-contract";
import {
  chatGenerationLockFailureResponse,
  withChatWriteLock,
} from "@/lib/gen/stream/generation-lock";

const requestSchema = z.object({
  versionId: z.string().trim().min(1).max(200),
});

const MAX_ENGINE_RESOURCE_ID_CHARS = 200;

/** Same fail-closed contract as POST /repair when the lease cannot be proven. */
function leaseUnavailableResponse() {
  return NextResponse.json(
    {
      success: false,
      error: "lease_unavailable",
      code: "lease_unavailable",
      retryable: true,
    },
    { status: 503, headers: { "Retry-After": "3" } },
  );
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ chatId: string }> },
) {
  try {
    const { chatId } = await ctx.params;
    if (!chatId || chatId.length > MAX_ENGINE_RESOURCE_ID_CHARS) {
      return NextResponse.json({ error: "Invalid chat ID" }, { status: 400 });
    }
    const body = await req.json().catch(() => ({}));
    const validation = requestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: "Validation failed", details: validation.error.issues },
        { status: 400 },
      );
    }

    const { versionId } = validation.data;
    const scoped = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
    if (!scoped) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }

    const latest = await getLatestVersion(scoped.chat.id).catch(() => null);
    if (latest && latest.id !== scoped.version.id) {
      return NextResponse.json(
        { error: "A newer version exists. Accept repair on the latest version instead." },
        { status: 409 },
      );
    }

    // Distributed lease (Plan C / P1 + L4): don't accept (= promote) while a
    // verify/repair job still holds an active lease on this version — that
    // job may still be mutating the row. Fail-closed: a probe/query error is
    // retryable 503, never "no lease" / "no pending repair".
    try {
      if (await hasActiveVersionLease(scoped.version.id)) {
        return NextResponse.json(
          {
            error: "A verify/repair job is currently running on this version. Try again shortly.",
            code: "version_busy",
          },
          { status: 409 },
        );
      }
    } catch (err) {
      console.warn(
        `[accept-repair] Lease probe unavailable on ${scoped.version.id}; failing closed (retryable):`,
        err,
      );
      return leaseUnavailableResponse();
    }

    // Accepting writes the repaired files into the newest version. A build
    // running in this chat saves its next version from the files it read when
    // it started, so the accepted repair would be missing from it: same gate
    // and 409 as every writer that is not a build.
    const gated = await withChatWriteLock(scoped.chat.id, () => acceptRepair(
      scoped.version.id,
      "Server repair accepted and applied.",
    ));
    if (gated.status === "held") {
      return chatGenerationLockFailureResponse("held", { chatId: scoped.chat.id });
    }
    const accepted = gated.value;
    if (accepted === "lease_unavailable") {
      return leaseUnavailableResponse();
    }
    if (accepted === "integration_migration_required") {
      return NextResponse.json(
        {
          error:
            "Reparationen ändrar eller tar bort en befintlig integration. Granska providerbytet och kör verifieringen igen.",
          code: "integration_migration_required",
          hasPendingRepair: true,
          retryable: false,
        },
        { status: 409 },
      );
    }
    if (!accepted) {
      return NextResponse.json(
        { error: "No pending server repair found for this version." },
        { status: 409 },
      );
    }

    await createEngineVersionErrorLogs([
      {
        chatId,
        versionId: accepted.id,
        level: "info",
        category: "server-repair:accepted",
        message: "User accepted pending server repair.",
        meta: {
          acceptedAt: new Date().toISOString(),
          serverOwned: false,
        },
      },
    ]).catch(() => null);

    // D04: the accepted repair approves the version, so a waiver for a final
    // rejection lapses and the version is charged as any approved version.
    // Best effort: any later settlement of the version does the same.
    try {
      await settleGenerationBillingAfterVerification({
        chatId: scoped.chat.id,
        versionId: accepted.id,
        ordinaryOnly: true,
      });
    } catch (error) {
      console.warn(
        "[accept-repair] Billing settlement deferred:",
        error instanceof Error ? error.message : String(error),
      );
    }

    return NextResponse.json({
      success: true,
      versionId: accepted.id,
      ...previewUrlField(accepted.preview_url),
      releaseState: accepted.release_state,
      verificationState: accepted.verification_state,
      verificationSummary: accepted.verification_summary,
      promotedAt: accepted.promoted_at,
    });
  } catch (error) {
    console.error("[accept-repair] Unexpected error:", error);
    return NextResponse.json({ error: "Accept repair failed" }, { status: 500 });
  }
}
