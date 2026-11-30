import type { InitHeroChoice } from "@/lib/builder/init-build-choices";
import { readHeroMediaStatus } from "@/lib/gen/verify/hero-media-check";

type HeroLog = { category?: string | null; meta?: unknown };

export type VersionHeroReceipt = {
  requested:
    | { kind: "none" }
    | { kind: "image" | "video"; placement: "before-title" | "after-title" }
    | null;
  status: ReturnType<typeof readHeroMediaStatus>;
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesOrder(recorded: unknown, order: InitHeroChoice) {
  if (!object(recorded) || recorded.kind !== order.kind) return false;
  if (order.kind === "none") return true;
  const url = new URL(order.url);
  // Desktop evidence retains origin + path (or just a path for a preview-hosted asset).
  return (
    recorded.placement === order.placement &&
    (recorded.url === url.origin + url.pathname || recorded.url === url.pathname)
  );
}

/** Logs come from the scoped version query, newest first. Expose only the order's display fields. */
export function buildVersionHeroReceipt(
  choice: InitHeroChoice | null | undefined,
  logs: ReadonlyArray<HeroLog>,
  revision: string | null,
): VersionHeroReceipt {
  if (!choice || !revision) return { requested: null, status: "unverified" };
  const requested =
    choice.kind === "none"
      ? { kind: choice.kind }
      : { kind: choice.kind, placement: choice.placement };
  const row = logs.find(
    (log) =>
      log.category === "product_postcheck.summary" || log.category === "product_postcheck.skipped",
  );
  const meta = object(row?.meta) ? row.meta : null;
  const check = meta?.heroMediaCheck;
  const status =
    object(check) && matchesOrder(check.requested, choice)
      ? readHeroMediaStatus({ category: row?.category, meta }, revision)
      : "unverified";
  return { requested, status };
}
