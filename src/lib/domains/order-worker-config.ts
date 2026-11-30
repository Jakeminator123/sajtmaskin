import { FEATURES } from "@/lib/config";

/** Keep existing pilot orders moving when new sales are paused and the tariff is retained. */
export function domainOrderWorkerEnabled(): boolean {
  return Boolean(FEATURES.useDomainPurchase || process.env.LOOPIA_SE_RESELLER_TARIFF);
}
