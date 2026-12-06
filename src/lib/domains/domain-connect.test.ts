// @vitest-environment node
import { Resolver } from "node:dns/promises";
import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { domainConnectUrl } from "./domain-connect";
import type { DnsRecord } from "./domain-observation";

const resolve = vi.fn();
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const fetcher = vi.fn();
const records: DnsRecord[] = [
  { type: "A", host: "exempel.se", value: "192.0.2.12", purpose: "configuration" },
  { type: "CNAME", host: "www.exempel.se", value: "site.example.", purpose: "configuration" },
];
beforeEach(() => {
  vi.stubEnv(
    "DOMAIN_CONNECT_PRIVATE_KEY",
    privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  );
  vi.stubEnv(
    "DOMAIN_CONNECT_TRUSTED_ORIGINS",
    "https://provider.example,https://login.provider.example",
  );
  resolve.mockReset().mockResolvedValue([["provider.example"]]);
  vi.spyOn(Resolver.prototype, "resolveTxt").mockImplementation(resolve);
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
function settings(ux = "https://login.provider.example") {
  return Response.json({ urlAPI: "https://provider.example", urlSyncUX: ux });
}
it("signs the exact observed records only after the approved provider confirms support", async () => {
  fetcher.mockResolvedValueOnce(settings()).mockResolvedValueOnce(new Response(""));
  const result = new URL((await domainConnectUrl("exempel.se", records))!);
  expect(result.origin).toBe("https://login.provider.example");
  expect(result.pathname).toBe(
    "/v2/domainTemplates/providers/sajtmaskin.se/services/website/apply",
  );
  expect(result.searchParams.get("target")).toBe("site.example");
  const sig = Buffer.from(result.searchParams.get("sig")!, "base64");
  result.searchParams.delete("sig");
  result.searchParams.delete("key");
  expect(verify("RSA-SHA256", Buffer.from(result.searchParams.toString()), publicKey, sig)).toBe(
    true,
  );
  expect(fetcher.mock.calls.every(([, opts]) => opts.redirect === "error")).toBe(true);
});
it("falls back for unsupported templates, untrusted discovery/consent URLs or additional challenges", async () => {
  resolve.mockResolvedValueOnce([["unknown.example"]]);
  expect(await domainConnectUrl("exempel.se", records)).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(settings("https://elsewhere.example"));
  expect(await domainConnectUrl("exempel.se", records)).toBeNull();
  fetcher
    .mockResolvedValueOnce(settings())
    .mockResolvedValueOnce(new Response("", { status: 404 }));
  expect(await domainConnectUrl("exempel.se", records)).toBeNull();
  expect(
    await domainConnectUrl("exempel.se", [
      ...records,
      { type: "TXT", host: "exempel.se", value: "v", purpose: "ownership" },
    ]),
  ).toBeNull();
  expect(resolve).toHaveBeenCalledTimes(3);
});
