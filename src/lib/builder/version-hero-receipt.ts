import type { InitHeroChoice } from "@/lib/builder/init-build-choices";
import { readHeroMediaStatus } from "@/lib/gen/verify/hero-media-check";

type HeroLog = { category?: string | null; meta?: unknown };

export type VersionHeroReceipt = {
  requested:
    | { kind: "none" }
    | { kind: "image" | "video"; placement: "before-title" | "after-title" }
    | null;
  status: ReturnType<typeof readHeroMediaStatus>;
  detail?: string;
};

const observationReasons: Record<string, string> = {
  controls_missing: "Videon saknar inbyggda uppspelningskontroller.",
  playback_unverified: "Webbläsaren kunde inte bekräfta att videon spelades upp.",
  wrong_kind: "Webbläsaren hittade en annan medietyp i heron.",
  wrong_url: "Det visade mediet har en annan källa än den kunden valde.",
  wrong_placement: "Mediet och rubriken visas i en annan ordning än den beställda.",
  missing_media: "Webbläsaren hittade inget synligt medium i heron.",
  multiple_media: "Flera synliga medier gjorde valet tvetydigt.",
  unexpected_media: "Webbläsaren hittade media i den textbaserade heron.",
  media_failed: "Webbläsaren kunde inte ladda mediet.",
  metadata_unavailable: "Mediet gick inte att läsa av i webbläsaren.",
  hero_not_identified: "Webbläsaren kunde inte identifiera startsidans hero.",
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

/** Only report browser observations associated with this version, revision and order. */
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
  if (row?.category !== "product_postcheck.summary" || meta?.attestedFilesRevision !== revision ||
      !object(check) || check.source !== "desktop-browser" || !matchesOrder(check.requested, choice)) {
    return { requested, status: "unverified" };
  }
  const status = readHeroMediaStatus({ category: row.category, meta }, revision);
  if (status === "verified" && choice.kind === "video") {
    const position = choice.placement === "before-title" ? "före" : "efter";
    return { requested, status, detail: `Webbläsaren spelade upp den valda videon ${position} rubriken med inbyggda kontroller.` };
  }
  const detail = typeof check.reason === "string" && Object.hasOwn(observationReasons, check.reason)
    ? observationReasons[check.reason] : undefined;
  return { requested, status, ...(detail && { detail }) };
}
