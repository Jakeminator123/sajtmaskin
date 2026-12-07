import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  domainIsFree,
  isLoopiaConfigured,
  loopiaCredentials,
  observeLoopiaOrder,
  submitLoopiaOrder,
  LoopiaOrderRejected,
} from "./loopia-client";
import { ensureLoopiaDns } from "./managed-dns";
import type { Registrant } from "@/lib/domains/registrant";
import type { DnsRecord } from "@/lib/domains/domain-observation";

const guard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/domain-orders", () => ({ withSelectedDomainWrite: guard }));
const scope = { projectId: "project", userId: "owner" };
const fetcher = vi.fn();
const calls = () => fetcher.mock.calls.map((args) => String(args[1]?.body));
const holder: Registrant = {
  firstname: "A&B",
  lastname: "Exempel",
  company: "",
  orgno: "000000-0000",
  street: "Testvägen 1",
  zip: "12345",
  city: "Exempel",
  email: "fixture@example.test",
  phone: "070-0000000",
  acceptedTerms: true,
};
function value(input: unknown): string {
  if (Array.isArray(input))
    return (
      "<array><data>" +
      input.map((v) => "<value>" + value(v) + "</value>").join("") +
      "</data></array>"
    );
  if (input && typeof input === "object")
    return (
      "<struct>" +
      Object.entries(input)
        .map(
          ([key, val]) =>
            "<member><name>" + key + "</name><value>" + value(val) + "</value></member>",
        )
        .join("") +
      "</struct>"
    );
  return typeof input === "number" ? "<int>" + input + "</int>" : "<string>" + input + "</string>";
}
function responds(...values: unknown[]) {
  for (const entry of values)
    fetcher.mockResolvedValueOnce(
      new Response(
        "<methodResponse><params><param><value>" +
          value(entry) +
          "</value></param></params></methodResponse>",
      ),
    );
}
const owned = { domain: "exempel.se", registered: 1, renewal_status: "NORMAL" };
const a: DnsRecord = {
  type: "A",
  host: "exempel.se",
  value: "192.0.2.12",
  purpose: "configuration",
};
const www: DnsRecord = {
  type: "CNAME",
  host: "www.exempel.se",
  value: "site.example.",
  purpose: "configuration",
};
beforeEach(() => {
  vi.stubEnv("LOOPIA_API_USER", "fixture");
  vi.stubEnv("LOOPIA_API_PASSWORD", "fixture");
  fetcher.mockReset();
  guard.mockReset().mockImplementation((_scope, _domain, apply) => apply());
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Loopia XML-RPC", () => {
  it("accepts the older local env spelling, but never mixes the two pairs", async () => {
    vi.stubEnv("LOOPIA_API_USER", "");
    vi.stubEnv("LOOPIA_API_PASSWORD", "");
    expect(isLoopiaConfigured()).toBe(false);

    vi.stubEnv("LOOPIA_USER", "legacy-user");
    expect(isLoopiaConfigured()).toBe(false);
    vi.stubEnv("LOOPIA_API_USER", "half-pair");
    expect(loopiaCredentials()).toBeNull();

    vi.stubEnv("LOOPIA_API", "legacy-secret");
    expect(loopiaCredentials()).toEqual({ user: "legacy-user", password: "legacy-secret" });
    responds("OK");
    expect(await domainIsFree("exempel.se")).toBe("OK");
    expect(calls()[0]).toContain("<string>legacy-user</string>");

    vi.stubEnv("LOOPIA_API_PASSWORD", "documented-secret");
    expect(loopiaCredentials()).toEqual({ user: "half-pair", password: "documented-secret" });
  });

  it.each([
    { LOOPIA_API_USER: "documented-user", LOOPIA_API: "legacy-secret" },
    { LOOPIA_USER: "legacy-user", LOOPIA_API_PASSWORD: "documented-secret" },
  ])("never builds a login from one pair's user and the other pair's password: %j", (env) => {
    for (const key of ["LOOPIA_API_USER", "LOOPIA_API_PASSWORD", "LOOPIA_USER", "LOOPIA_API"]) vi.stubEnv(key, "");
    for (const [key, val] of Object.entries(env)) vi.stubEnv(key, val);
    expect(loopiaCredentials()).toBeNull();
    expect(isLoopiaConfigured()).toBe(false);
  });

  it("reads availability and sends a holder for the exact DNS-capable reseller order", async () => {
    responds("OK", { status: "OK", order_reference: "ref1" });
    expect(await domainIsFree("exempel.se")).toBe("OK");
    expect(await submitLoopiaOrder("exempel.se", holder)).toBe("ref1");
    const xml = calls()[1];
    expect(xml).toContain("<methodName>createNewAccount</methodName>");
    for (const text of ["A&amp;B", "country_iso2", "SE", "NO_CONFIG", "LOOPIADNS", holder.email])
      expect(xml).toContain(text);
    expect(xml).not.toContain("acceptedTerms");
    expect(xml.match(/<boolean>1<\/boolean>/g)).toHaveLength(4);
  });

  it("only explicit registrar rejection proves a purchase failed", async () => {
    responds({ status: "DOMAIN_OCCUPIED" }, { status: "OK" });
    await expect(submitLoopiaOrder("exempel.se", holder)).rejects.toBeInstanceOf(
      LoopiaOrderRejected,
    );
    await expect(submitLoopiaOrder("exempel.se", holder)).rejects.not.toBeInstanceOf(
      LoopiaOrderRejected,
    );
  });

  it.each([
    [401, "AUTH_ERROR"], [40001, "DOMAIN_OCCUPIED"], [50001, "BAD_INDATA"], [60001, "INSUFFICIENT_FUNDS"],
  ])("classifies documented registrar fault %i without retaining holder details", async (code, reason) => {
    const fault = "<methodResponse><fault><value>" + value({ faultCode: code, faultString: holder.email }) +
      "</value></fault></methodResponse>";
    fetcher.mockResolvedValueOnce(new Response(fault));
    await expect(submitLoopiaOrder(owned.domain, holder)).rejects.toEqual(new LoopiaOrderRejected(String(reason)));
    if (code === 40001) {
      fetcher.mockResolvedValueOnce(new Response(fault));
      expect(await domainIsFree(owned.domain)).toBe("DOMAIN_OCCUPIED");
    }
  });

  it("retains ambiguous faults for reconciliation without exposing provider text", async () => {
    fetcher.mockResolvedValueOnce(new Response("<methodResponse><fault><value>" +
      value({ faultCode: 404, faultString: holder.email }) + "</value></fault></methodResponse>"));
    await expect(submitLoopiaOrder(owned.domain, holder)).rejects.toEqual(new Error("Unconfirmed Loopia RPC fault"));
  });

  it.each([true, false])("checks the current selected project before DNS mutation (host exists %s)", async (exists) => {
    responds(owned, exists ? ["@"] : [], []);
    guard.mockRejectedValueOnce(new Error("Project domain is no longer selected"));
    await expect(ensureLoopiaDns("cust1", owned.domain, [a], scope)).rejects.toThrow("no longer selected");
    expect(guard).toHaveBeenCalledWith(scope, owned.domain, expect.any(Function));
    expect(calls().some((body) => body.includes("<methodName>add"))).toBe(false);
  });

  it("never treats processing or an unrelated domain in the customer account as registration", async () => {
    const processed = { order_status: "PROCESSED", customer_number: "cust1" };
    responds(
      { order_status: "PENDING" },
      processed,
      { ...owned, domain: "annan.se" },
      processed,
      { ...owned, registered: 0 },
      processed,
      owned,
    );
    for (let i = 0; i < 3; i++)
      expect((await observeLoopiaOrder("ref1", "exempel.se")).status).toBe("pending");
    expect(await observeLoopiaOrder("ref1", "exempel.se")).toEqual({
      status: "registered",
      customer: "cust1",
    });
    expect(calls().at(-1)).toContain("<string>cust1</string>");
  });

  it("adds only missing records and preserves existing mail and matching host values", async () => {
    responds(owned, ["@", "www"], [{ type: "MX", rdata: "mail.example." }], "OK", [
      { type: "CNAME", rdata: "SITE.EXAMPLE" },
    ]);
    await ensureLoopiaDns("cust1", owned.domain, [a, www], scope);
    const writes = calls().filter((body) => body.includes("<methodName>addZoneRecord"));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain(a.value);
    expect(writes[0]).toContain("<string>cust1</string>");
    expect(calls().join("")).not.toContain("removeZoneRecord");
  });
  it("rejects foreign hosts before any provider call, and refuses conflicting records", async () => {
    await expect(
      ensureLoopiaDns("cust1", owned.domain, [{ ...a, host: "other.se" }], scope),
    ).rejects.toThrow("outside");
    expect(fetcher).not.toHaveBeenCalled();
    responds(owned, ["@"], [{ type: "A", rdata: "192.0.2.55" }]);
    await expect(ensureLoopiaDns("cust1", owned.domain, [a], scope)).rejects.toThrow("Conflicting");
    expect(calls().join("")).not.toContain("<methodName>addZoneRecord");
  });
  it("requires proof of the exact registered zone before writing DNS", async () => {
    responds({ ...owned, domain: "annan.se" });
    await expect(ensureLoopiaDns("cust1", owned.domain, [a], scope)).rejects.toThrow("ownership");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
