import { withSelectedDomainWrite, type DomainWriteScope } from "@/lib/db/services/domain-orders";
import { loopiaRpc } from "./loopia-client";
import type { DnsRecord } from "@/lib/domains/domain-observation";

function sameValue(type: string, a: string, b: string) {
  return type === "CNAME"
    ? a.toLowerCase().replace(/\.$/, "") === b.toLowerCase().replace(/\.$/, "")
    : a === b;
}

/** Only the order's Loopia customer account and the exact purchased zone are writable. */
export async function ensureLoopiaDns(
  customer: string,
  domain: string,
  records: DnsRecord[],
  scope: DomainWriteScope,
): Promise<void> {
  if (!customer || !records.length) throw new Error("Missing Loopia account or DNS instructions");
  const requested = new Map<string, DnsRecord[]>();
  for (const record of records) {
    const host = record.host.toLowerCase().replace(/\.$/, "");
    if (host !== domain && !host.endsWith("." + domain))
      throw new Error("DNS host outside purchased zone");
    const relative = host === domain ? "@" : host.slice(0, -(domain.length + 1));
    const expected =
      record.purpose === "ownership"
        ? record.type === "TXT"
        : relative === "@"
          ? ["A", "AAAA"].includes(record.type)
          : ["A", "AAAA", "CNAME"].includes(record.type);
    if (!expected || !record.value) throw new Error("Unsupported DNS instruction");
    requested.set(relative, [...(requested.get(relative) ?? []), record]);
  }

  const ownership = await loopiaRpc("getDomain", customer, domain);
  if (
    !ownership ||
    typeof ownership !== "object" ||
    Array.isArray(ownership) ||
    ownership.domain !== domain ||
    ownership.registered !== 1 ||
    ownership.renewal_status === "NOT_HANDLED_BY_LOOPIA"
  )
    throw new Error("Loopia ownership not confirmed");
  const names = await loopiaRpc("getSubdomains", customer, domain);
  if (!Array.isArray(names)) throw new Error("Unknown Loopia zone");
  for (const [name, desired] of requested) {
    if (!names.includes(name)) {
      const created = await withSelectedDomainWrite(scope, domain, () =>
        loopiaRpc("addSubdomain", customer, domain, name),
      );
      if (created !== "OK") throw new Error("Could not create Loopia host");
    }
    const current = await loopiaRpc("getZoneRecords", customer, domain, name);
    if (!Array.isArray(current)) throw new Error("Unknown Loopia DNS records");
    const existing = current.map((entry) => {
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        typeof entry.type !== "string" ||
        typeof entry.rdata !== "string"
      )
        throw new Error("Invalid Loopia record");
      return { type: entry.type, data: entry.rdata };
    });
    const websiteRecords = desired.filter((record) => record.purpose === "configuration");
    if (
      websiteRecords.length &&
      existing.some(
        (row) =>
          ["A", "AAAA", "CNAME"].includes(row.type) &&
          !websiteRecords.some(
            (want) => want.type === row.type && sameValue(row.type, row.data, want.value),
          ),
      )
    ) {
      throw new Error("Conflicting DNS records require owner review");
    }
    for (const record of desired) {
      if (
        existing.some(
          (row) => row.type !== record.type && (row.type === "CNAME" || record.type === "CNAME"),
        )
      ) {
        throw new Error("Conflicting DNS records require owner review");
      }
      if (
        existing.some(
          (row) => row.type === record.type && sameValue(row.type, row.data, record.value),
        )
      )
        continue;
      const rdata = record.type === "CNAME" ? record.value.replace(/\.$/, "") + "." : record.value;
      const outcome = await withSelectedDomainWrite(scope, domain, () =>
        loopiaRpc("addZoneRecord", customer, domain, name, { type: record.type, rdata, ttl: 3600, priority: 0 }),
      );
      if (outcome !== "OK") throw new Error("Loopia DNS write unconfirmed");
      existing.push({ type: record.type, data: rdata });
    }
  }
}
