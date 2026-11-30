import { NextResponse } from "next/server";
import { isCronRefreshAuthorized } from "@/app/api/shadcn/registry/refresh/cron-auth";
import { FEATURES } from "@/lib/config";
import { claimDueDomainOrders, releaseExpiredPendingOrders } from "@/lib/db/services/domain-orders";
import { advanceDomainOrder } from "@/lib/domains/reconcile-order";

export const maxDuration = 120;

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET?.trim() || !isCronRefreshAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!FEATURES.useDomainPurchase && !process.env.LOOPIA_SE_RESELLER_TARIFF)
    return NextResponse.json({ checked: 0 });
  await releaseExpiredPendingOrders();
  const orders = await claimDueDomainOrders(3);
  const results = await Promise.allSettled(orders.map(advanceDomainOrder));
  const failed = results.filter((result) => result.status === "rejected").length;
  return NextResponse.json({ checked: orders.length, failed }, { status: failed ? 503 : 200 });
}
