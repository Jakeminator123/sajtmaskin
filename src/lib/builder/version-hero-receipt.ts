import type { InitHeroChoice } from "@/lib/builder/init-build-choices";
import { readHeroMediaStatus, readHeroMediaViewports, type HeroViewportStatuses } from "@/lib/gen/verify/hero-media-check";

type HeroLog = { category?: string | null; meta?: unknown };

export type VersionHeroReceipt = {
  requested:
    | { kind: "none" }
    | { kind: "image" | "video"; placement: "before-title" | "after-title" }
    | null;
  status: ReturnType<typeof readHeroMediaStatus>;
  detail?: string;
  viewports?: HeroViewportStatuses;
};

const observationReasons: Record<string, string> = {
  viewport_unconfirmed: "Webbläsaren kunde inte bekräfta den avsedda skärmbredden.",
  browser_not_run: "Kontrollen kunde inte läsa vyn.",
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
  if (!row || !meta || !object(check) || !matchesOrder(check.requested, choice)) {
    return { requested, status: "unverified" };
  }
  const proof = { category: row.category, meta };
  const viewports = readHeroMediaViewports(proof, revision);
  if (!viewports) return { requested, status: "unverified" };
  const status = readHeroMediaStatus(proof, revision);
  if (status === "verified" && choice.kind === "video") {
    const position = choice.placement === "before-title" ? "före" : "efter";
    return { requested, status, viewports, detail: `Webbläsaren spelade upp den valda videon ${position} rubriken med inbyggda kontroller.` };
  }
  const views = object(check.viewports) ? check.viewports : null;
  const details: string[] = [];
  for (const viewport of ["desktop", "mobile"] as const) {
    if (viewports[viewport] === "verified") continue;
    const view = views?.[viewport] ?? (viewport === "desktop" && !views ? check : null);
    const reason = object(view) && typeof view.reason === "string" ? view.reason : null;
    if (reason && Object.hasOwn(observationReasons, reason)) {
      details.push((viewport === "desktop" ? "Dator – " : "Mobil – ") + observationReasons[reason]);
    }
  }
  return { requested, status, viewports, ...(details.length && { detail: details.join(" ") }) };
}
