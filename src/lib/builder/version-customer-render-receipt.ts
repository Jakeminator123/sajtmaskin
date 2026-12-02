import type { CustomerRenderBehavior, CustomerRenderStatus } from "@/lib/gen/verify/customer-render-evidence";
import {
  filesRevisionFromPostcheckMeta, PRODUCT_POSTCHECK_SKIPPED_CATEGORY, PRODUCT_POSTCHECK_SUMMARY_CATEGORY,
} from "@/lib/gen/verify/product-postcheck-verdict";

export type VersionCustomerRenderReceipt = {
  status: CustomerRenderStatus;
  behaviors: CustomerRenderBehavior[];
};

function renderStatus(value: unknown): value is CustomerRenderStatus {
  return value === "passed" || value === "mismatch" || value === "unverified";
}

function renderBehavior(value: unknown): value is CustomerRenderBehavior {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<CustomerRenderBehavior>;
  if (row.kind === "live_market_data") return row.route === null && row.status === "unverified";
  const illustration = row.kind === "illustration_text" || row.kind === "illustration_replacement" ||
    row.kind === "illustration_interaction";
  return (illustration || row.kind === "motion" || row.kind === "control" || row.kind === "framer_motion") &&
    ((illustration && row.route === null && row.status === "unverified") ||
      (typeof row.route === "string" && row.route.startsWith("/"))) &&
    renderStatus(row.status);
}

/** Use one receipt from the selected version's exact file revision. */
export function buildVersionCustomerRenderReceipt(
  logs: ReadonlyArray<{ category?: string | null; meta?: unknown }>, revision: string | null,
): VersionCustomerRenderReceipt | undefined {
  if (!revision) return undefined;
  const row = logs.find(({ category, meta }) =>
    (category === PRODUCT_POSTCHECK_SUMMARY_CATEGORY || category === PRODUCT_POSTCHECK_SKIPPED_CATEGORY) &&
    filesRevisionFromPostcheckMeta(meta) === revision);
  const receipt = (row?.meta as { customerRender?: { status?: unknown; behaviors?: unknown } } | undefined)?.customerRender;
  if (!renderStatus(receipt?.status)) return undefined;
  const behaviors = Array.isArray(receipt?.behaviors) ? receipt.behaviors.filter(renderBehavior) : [];
  return { status: receipt.status, behaviors };
}
