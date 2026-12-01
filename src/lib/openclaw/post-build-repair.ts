import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { OpenClawBuilderTarget } from "./builder-target";

export type PostBuildRepairEvidence = { filesRevision: string; diagnosis: string };
export type PostBuildRepairTarget = OpenClawBuilderTarget & PostBuildRepairEvidence;
export type PostBuildRepairGrant = PostBuildRepairTarget & { baseActionId: string };

export type PostBuildRepairExecution = {
  agentCustomerTurnId: string;
  agentActionId: string;
  baseActionId: string;
  attemptId: string;
  trigger: "automatic" | "explicit";
};

type PostBuildRepairCheck =
  | { kind: "verified"; target: PostBuildRepairTarget }
  | { kind: "pending" | "retryable-error" | "unavailable" };

export async function checkPostBuildRepairTarget(
  chatId: string,
  versionId: string,
): Promise<PostBuildRepairCheck> {
  try {
    const response = await fetch(
      `${engineChatBaseUrl(chatId)}/versions?agentRepairVersionId=${encodeURIComponent(versionId)}`,
      { cache: "no-store", signal: AbortSignal.timeout(8_000) },
    );
    if (!response.ok) {
      return { kind: response.status >= 500 || response.status === 408 || response.status === 429
        ? "retryable-error" : "unavailable" };
    }
    const data = (await response.json()) as {
      agentRepair?: { status?: unknown; versionId?: unknown; filesRevision?: unknown; diagnosis?: unknown } | null;
    };
    const repair = data.agentRepair;
    if (repair?.versionId !== versionId || repair.status === "unavailable") return { kind: "unavailable" };
    if (repair.status === "pending") return { kind: "pending" };
    if (repair.status !== "verified" || typeof repair.filesRevision !== "string" || !repair.filesRevision ||
        typeof repair.diagnosis !== "string" || !repair.diagnosis.trim()) return { kind: "unavailable" };
    return { kind: "verified", target: { chatId, versionId, filesRevision: repair.filesRevision, diagnosis: repair.diagnosis } };
  } catch {
    return { kind: "retryable-error" };
  }
}
