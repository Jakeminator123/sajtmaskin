import { beforeEach, expect, it, vi } from "vitest";
import type { DomainOrder } from "@/lib/db/services/domain-orders";
import { advanceDomainOrder } from "./reconcile-order";

const m = vi.hoisted(() => ({
  project: vi.fn(),
  site: vi.fn(),
  claim: vi.fn(),
  defer: vi.fn(),
  mark: vi.fn(),
  flag: vi.fn(),
  enabled: vi.fn(),
  link: vi.fn(),
  verify: vi.fn(),
  dns: vi.fn(),
}));
vi.mock("@/lib/db/services/projects", () => ({ getProjectById: m.project }));
vi.mock("@/lib/projects/site-overview", () => ({ getProjectSiteOverview: m.site }));
vi.mock("@/lib/db/services/domain-orders", () => ({
  claimPurchasedDomainConnection: m.claim,
  flagUnconfirmedDomainDispatch: m.flag,
  deferDomainConnection: m.defer,
  setDomainAddedToProject: m.mark,
}));
vi.mock("@/lib/loopia/managed-dns", () => ({ ensureLoopiaDns: m.dns }));
vi.mock("./fulfilment", () => ({
  fulfilDomainOrder: vi.fn(),
  reconcileRegistration: vi.fn(),
  refundDomainOrder: vi.fn(),
}));
vi.mock("./customer-domain-flow", () => ({
  customerDomainWritesEnabled: m.enabled,
  dnsInstructionRecords: (snap: { records: unknown[] }) => snap.records,
  linkCustomerDomain: m.link,
  verifyCustomerDomain: m.verify,
}));
const order = {
  id: "o",
  project_id: "p",
  user_id: "u",
  domain: "exempel.se",
  status: "registered",
  loopia_customer_number: "c",
} as DomainOrder;
const ready = { connection: "connected", dns: "valid", ownership: "verified", https: "valid" };
const snapshot = { primary: ready, liveDomain: order.domain, redirectArmed: true, companion: {} };
const records = [{ type: "A", host: order.domain, value: "192.0.2.12", purpose: "configuration" }];
beforeEach(() => {
  vi.resetAllMocks();
  m.project.mockResolvedValue({ id: "p", user_id: "u", custom_domain: null });
  m.site.mockResolvedValue({ vercelProjectId: "vc", chatId: "owned-chat", liveAt: new Date() });
  m.enabled.mockReturnValue(true);
  m.claim.mockResolvedValue(true);
  m.link.mockResolvedValue({ ok: true, snapshot: { records } });
  m.verify.mockResolvedValue({ ok: true, snapshot });
});
it("attaches the purchased zone to the published project and marks it live after observed HTTPS and redirect", async () => {
  await advanceDomainOrder(order);
  expect(m.link).toHaveBeenCalledWith({
    hosting: { appProjectId: "p", chatId: "owned-chat", vercelProjectId: "vc" },
    domain: order.domain,
    purchase: { orderId: "o", userId: "u" },
  });
  expect(m.dns).toHaveBeenCalledWith("c", order.domain, records, { projectId: "p", userId: "u", orderId: "o" });
  expect(m.mark).toHaveBeenCalledWith("o", true);
});
it.each([{ user_id: "other" }, { user_id: "u", custom_domain: "annan.se" }])(
  "leaves another owner's project or selected address alone",
  async (project) => {
    m.project.mockResolvedValue(project);
    await advanceDomainOrder(order);
    expect(m.link).not.toHaveBeenCalled();
    expect(m.dns).not.toHaveBeenCalled();
    expect(m.defer).toHaveBeenCalledWith("o", null);
  },
);
it("waits for publishing, respects unlink and leaves an unverified connection pending", async () => {
  m.site.mockResolvedValueOnce({ vercelProjectId: "vc", liveAt: null });
  await advanceDomainOrder(order);
  expect(m.claim).not.toHaveBeenCalled();
  m.claim.mockResolvedValueOnce(false);
  await advanceDomainOrder(order);
  expect(m.link).not.toHaveBeenCalled();
  m.verify.mockResolvedValue({
    ok: true,
    snapshot: { ...snapshot, primary: { ...ready, https: "unknown" } },
  });
  await advanceDomainOrder(order);
  expect(m.mark).not.toHaveBeenCalled();
});
