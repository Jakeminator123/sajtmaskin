import type { ChatReadiness, ChatReadinessInfo, ChatReadinessItem } from "@/lib/chat-readiness";

/** Badge / rubrik bredvid "Lansering" — en källa för hela byggaren. */
export function formatDeployReadinessStatusLabel(readiness: ChatReadiness): string {
  if (readiness.status === "blocked") {
    const n = readiness.blockers.length;
    return n === 1 ? "1 spärr" : `${n} spärrar`;
  }
  if (readiness.status === "warning") {
    const n = readiness.warnings.length;
    return `${n} varning${n === 1 ? "" : "ar"}`;
  }
  return "Redo att publicera";
}

export function deployReadinessBadgeClassName(readiness: ChatReadiness): string {
  if (readiness.status === "blocked") {
    return "border-red-500/30 bg-red-500/10 text-red-200";
  }
  if (readiness.status === "warning") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-200";
  }
  return "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";
}

export type PublishNotice = {
  id: string;
  title: string;
  detail: string | null;
  /** Sentence the owner must tick before Publicera is enabled. */
  confirmLabel: string | null;
};

/** H02: readiness warnings the publish dialog shows before deploy (`item.publish`). */
export function publishNoticesFromReadiness(
  readiness: ChatReadiness | null | undefined,
): PublishNotice[] {
  if (!readiness) return [];
  return readiness.warnings
    .filter((item) => item.publish)
    .map((item) => ({
      id: item.id,
      title: item.title,
      detail: item.detail?.trim() || null,
      confirmLabel: item.publish?.confirmLabel?.trim() || null,
    }));
}

/**
 * H02: true when the publish dialog cannot know what visitors will meet —
 * readiness never arrived or its latest poll failed. The dialog then says so
 * in one neutral line; publishing stays open (advisory, no block).
 */
export function isPublishCheckUnavailable(
  readiness: ChatReadiness | null | undefined,
  state: { isLoading: boolean; isError: boolean },
): boolean {
  return state.isError || (!readiness && !state.isLoading);
}

export function envKeysForReadinessItem(
  item: ChatReadinessItem,
  info: ChatReadinessInfo,
): string[] {
  if (item.envKeys && item.envKeys.length > 0) return item.envKeys;
  if (item.id === "placeholder-env") return info.placeholderCoveredKeys ?? [];
  if (item.id === "feature-runtime-env") return info.featureRuntimeKeys ?? [];
  if (item.id === "warn-only-env") return info.warnOnlyKeys ?? [];
  if (item.id === "missing-env") {
    return info.buildBlockingKeys ?? info.missingEnvKeys;
  }
  return [];
}
