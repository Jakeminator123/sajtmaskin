import { createPrivateKey, sign } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { isIPv4 } from "node:net";
import type { DnsRecord } from "./domain-observation";
import template from "../../../config/domain-connect/sajtmaskin.se.website.json";

/** DNS provider consent flow; the server only discovers capabilities and signs the observed website records. */
export async function domainConnectUrl(
  domain: string,
  records: DnsRecord[],
): Promise<string | null> {
  const pem = process.env.DOMAIN_CONNECT_PRIVATE_KEY;
  const allow = new Set(
    (process.env.DOMAIN_CONNECT_TRUSTED_ORIGINS ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
  if (!pem || !allow.size || records.length !== 2) return null;
  const ipv4 = records.find(
    (r) => r.purpose === "configuration" && r.type === "A" && r.host === domain,
  )?.value;
  const target = records
    .find((r) => r.purpose === "configuration" && r.type === "CNAME" && r.host === "www." + domain)
    ?.value.replace(/\.$/, "");
  if (!ipv4 || !isIPv4(ipv4) || !target || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(target)) return null;

  function trustedBase(raw: unknown): string {
    if (typeof raw !== "string") throw new Error("Missing provider endpoint");
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      !allow.has(url.origin) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error("Unsupported DNS provider");
    }
    return url.href.replace(/\/$/, "");
  }

  try {
    const resolver = new Resolver({ timeout: 1500, tries: 1 });
    const txt = await resolver.resolveTxt("_domainconnect." + domain);
    if (txt.length !== 1) return null;
    const discovery = trustedBase("https://" + txt[0].join(""));
    const options = {
      signal: AbortSignal.timeout(3000),
      redirect: "error",
      cache: "no-store",
    } as const;
    const response = await fetch(
      discovery + "/v2/" + encodeURIComponent(domain) + "/settings",
      options,
    );
    if (!response.ok) return null;
    const settings = await response.json();
    const path =
      "/v2/domainTemplates/providers/" + template.providerId + "/services/" + template.serviceId;
    const apply = trustedBase(settings.urlSyncUX) + path + "/apply";
    const supports = await fetch(trustedBase(settings.urlAPI) + path, options);
    if (supports.status !== 200) return null;
    const query = new URLSearchParams({ domain, ipv4, target });
    const privateKey = createPrivateKey(pem.replaceAll("\\n", "\n"));
    if (privateKey.asymmetricKeyType !== "rsa") return null;
    const signature = sign("RSA-SHA256", Buffer.from(query.toString()), privateKey);
    query.set("sig", signature.toString("base64"));
    query.set("key", "_dcpubkeyv1");
    return apply + "?" + query.toString();
  } catch {
    return null;
  }
}
