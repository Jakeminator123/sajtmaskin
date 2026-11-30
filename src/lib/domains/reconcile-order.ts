import { getProjectById } from "@/lib/db/services/projects";
import { getProjectSiteOverview } from "@/lib/projects/site-overview";
import {
  setDomainAddedToProject,
  deferDomainConnection,
  flagUnconfirmedDomainDispatch,
  claimPurchasedDomainConnection,
  type DomainOrder,
} from "@/lib/db/services/domain-orders";
import { ensureLoopiaDns } from "@/lib/loopia/managed-dns";
import {
  customerDomainWritesEnabled,
  dnsInstructionRecords,
  linkCustomerDomain,
  verifyCustomerDomain,
} from "./customer-domain-flow";
import { reconcileDomainCheckout } from "./checkout-state";
import { fulfilDomainOrder, reconcileRegistration, refundDomainOrder } from "./fulfilment";

export async function advanceDomainOrder(order: DomainOrder) {
  if (order.status === "pending_payment") return reconcileDomainCheckout(order);
  if (order.status === "paid") return fulfilDomainOrder(order);
  if (order.status === "registering") {
    if (!order.order_id && order.failure_reason === "dispatch_started")
      return flagUnconfirmedDomainDispatch(order.id);
    return reconcileRegistration(order);
  }
  if (
    order.status === "registration_failed" &&
    order.failure_reason?.startsWith("refund_pending:")
  ) {
    await refundDomainOrder(order, "retry_pending_refund");
    return;
  }
  if (
    order.status !== "registered" ||
    order.domain_added_to_project ||
    !order.loopia_customer_number
  )
    return;
  const project = await getProjectById(order.project_id);
  if (
    !project ||
    !order.user_id ||
    project.user_id !== order.user_id ||
    (project.custom_domain && project.custom_domain !== order.domain)
  ) {
    // A new purchase must never replace a different site address automatically.
    return deferDomainConnection(order.id, null);
  }
  if (!customerDomainWritesEnabled())
    return deferDomainConnection(order.id, new Date(Date.now() + 3600_000));
  const site = await getProjectSiteOverview(project.id);
  if (!site?.vercelProjectId || !site.liveAt)
    return deferDomainConnection(order.id, new Date(Date.now() + 600_000));
  if (!(await claimPurchasedDomainConnection(order))) return deferDomainConnection(order.id, null);
  const hosting = {
    appProjectId: project.id,
    vercelProjectId: site.vercelProjectId,
    chatId: site.chatId,
  };
  const purchase = { orderId: order.id, userId: order.user_id };
  const linked = await linkCustomerDomain({
    hosting,
    domain: order.domain,
    purchase,
  });
  if (!linked.ok) return;
  const records = dnsInstructionRecords(linked.snapshot);
  if (records.length) {
    await ensureLoopiaDns(order.loopia_customer_number, order.domain, records, {
      projectId: project.id, ...purchase,
    });
  }
  const verification = await verifyCustomerDomain({
    hosting,
    domain: order.domain,
    requireStoredCandidate: true,
  });
  const primary = verification.ok ? verification.snapshot.primary : null;
  if (
    primary?.connection === "connected" &&
    primary.dns === "valid" &&
    primary.ownership === "verified" &&
    primary.https === "valid" &&
    verification.ok &&
    verification.snapshot.liveDomain === order.domain &&
    (!verification.snapshot.companion || verification.snapshot.redirectArmed)
  ) {
    await setDomainAddedToProject(order.id, true);
  }
}
