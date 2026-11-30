import type { InitHeroChoice } from "@/lib/builder/init-build-choices";
import { readHeroMediaStatus } from "@/lib/gen/verify/hero-media-check";

type HeroLog = { category?: string | null; meta?: Record<string, unknown> | null };

export type VersionHeroReceipt = {
  requested:
    | { kind: "none" }
    | { kind: "image" | "video"; placement: "before-title" | "after-title" }
    | null;
  status: ReturnType<typeof readHeroMediaStatus>;
};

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
  const check = row?.meta?.heroMediaCheck;
  const checked =
    check && typeof check === "object" && "requested" in check ? check.requested : null;
  let sameOrder = Boolean(
    checked && typeof checked === "object" && "kind" in checked && checked.kind === choice.kind,
  );
  if (sameOrder && choice.kind !== "none") {
    const url = new URL(choice.url);
    // The browser receipt stores an origin + path, or a path for a same-origin preview asset.
    sameOrder = Boolean(
      checked &&
      typeof checked === "object" &&
      "placement" in checked &&
      checked.placement === choice.placement &&
      "url" in checked &&
      (checked.url === url.origin + url.pathname || checked.url === url.pathname),
    );
  }
  return { requested, status: sameOrder ? readHeroMediaStatus(row, revision) : "unverified" };
}
