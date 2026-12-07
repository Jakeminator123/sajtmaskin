import { load, type CheerioAPI } from "cheerio";
import type { Registrant } from "@/lib/domains/registrant";

const ENDPOINT = "https://api.loopia.se/RPCSERV";

/**
 * `LOOPIA_API_USER` and `LOOPIA_API_PASSWORD` are the documented names.
 * `LOOPIA_USER` and `LOOPIA_API` are the names older local env files carry
 * for the same two values. A complete documented pair always wins, and the two
 * spellings are never mixed into one login.
 */
export function loopiaCredentials(): { user: string; password: string } | null {
  for (const [userKey, passwordKey] of [
    ["LOOPIA_API_USER", "LOOPIA_API_PASSWORD"],
    ["LOOPIA_USER", "LOOPIA_API"],
  ] as const) {
    const user = process.env[userKey]?.trim();
    const password = process.env[passwordKey]?.trim();
    if (user && password) return { user, password };
  }
  return null;
}

export function isLoopiaConfigured(): boolean {
  return loopiaCredentials() !== null;
}

type RpcValue = string | number | boolean | RpcValue[] | { [key: string]: RpcValue };

function struct(value: RpcValue): Record<string, RpcValue> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Loopia struct");
  return value;
}

function xml(value: RpcValue): string {
  if (typeof value === "string") {
    return (
      "<string>" +
      value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
      "</string>"
    );
  }
  if (typeof value === "number") return "<int>" + value + "</int>";
  if (typeof value === "boolean") return "<boolean>" + Number(value) + "</boolean>";
  if (Array.isArray(value)) throw new Error("Unexpected XML-RPC array parameter");
  const members = Object.entries(value).map(
    ([name, val]) => "<member><name>" + name + "</name><value>" + xml(val) + "</value></member>",
  );
  return "<struct>" + members.join("") + "</struct>";
}

function decode($: CheerioAPI, value: ReturnType<CheerioAPI>): RpcValue {
  if (value.length !== 1) throw new Error("Invalid Loopia response");
  const typed = value.children().first();
  if (typed.is("struct")) {
    const entries = typed
      .children("member")
      .toArray()
      .map((element) => {
        const member = $(element);
        return [member.children("name").text(), decode($, member.children("value"))];
      });
    return Object.fromEntries(entries);
  }
  if (typed.is("array")) {
    return typed
      .children("data")
      .children("value")
      .toArray()
      .map((element) => decode($, $(element)));
  }
  if (typed.is("int, i4")) return Number(typed.text());
  if (typed.is("boolean")) return typed.text() === "1";
  if (!typed.length || typed.is("string")) return value.text();
  throw new Error("Unexpected Loopia type");
}

// Loopia documents these as rejections before an order can be accepted.
const rejectedFaults: Readonly<Record<string, string>> = {
  "401": "AUTH_ERROR",
  "40001": "DOMAIN_OCCUPIED",
  "40004": "BAD_INDATA",
  "40011": "BAD_INDATA",
  "40014": "BAD_INDATA",
  "40015": "BAD_INDATA",
  "50001": "BAD_INDATA",
  "60001": "INSUFFICIENT_FUNDS",
};

export async function loopiaRpc(method: string, ...params: RpcValue[]): Promise<RpcValue> {
  const credentials = loopiaCredentials();
  if (!credentials) throw new Error("Loopia credentials missing");
  const encoded = [credentials.user, credentials.password, ...params].map(
    (param) => "<param><value>" + xml(param) + "</value></param>",
  );
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "text/xml; charset=utf-8" },
    body:
      '<?xml version="1.0" encoding="UTF-8"?><methodCall><methodName>' +
      method +
      "</methodName><params>" +
      encoded.join("") +
      "</params></methodCall>",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Loopia HTTP " + response.status);
  const $ = load(await response.text(), { xmlMode: true });
  // Fault strings can contain submitted contact details. Never return or log them.
  const fault = $("methodResponse > fault, methodresponse > fault");
  if (fault.length) {
    const code = fault.find("struct > member").filter((_, member) =>
      $(member).children("name").text() === "faultCode",
    ).children("value").children("int, i4").text().trim();
    const reason = Object.hasOwn(rejectedFaults, code) ? rejectedFaults[code] : undefined;
    if (reason && method === "createNewAccount") throw new LoopiaOrderRejected(reason);
    if (reason && method === "domainIsFree") return reason;
    throw new Error("Unconfirmed Loopia RPC fault");
  }
  return decode($, $("methodResponse > params > param > value"));
}

export async function domainIsFree(domain: string) {
  try {
    const status = await loopiaRpc("domainIsFree", domain);
    if (status === "OK" || status === "DOMAIN_OCCUPIED" || status === "AUTH_ERROR") return status;
  } catch {
    /* A timed-out lookup gives no availability verdict. */
  }
  return "UNKNOWN_ERROR";
}

/** Only explicit rejection proves a purchase was not accepted. */
export class LoopiaOrderRejected extends Error {}

export async function submitLoopiaOrder(domain: string, holder: Registrant): Promise<string> {
  const { acceptedTerms, ...contact } = holder;
  const result = struct(
    await loopiaRpc(
      "createNewAccount",
      domain,
      {
        ...contact,
        country_iso2: "SE",
        street2: "",
        cell: "",
        fax: "",
      },
      true,
      true,
      true,
      "NO_CONFIG",
      "LOOPIADNS",
      acceptedTerms,
    ),
  );
  if (["AUTH_ERROR", "BAD_INDATA", "DOMAIN_OCCUPIED", "INSUFFICIENT_FUNDS"].includes(String(result.status))) {
    throw new LoopiaOrderRejected(String(result.status));
  }
  if (
    result.status !== "OK" ||
    typeof result.order_reference !== "string" ||
    !result.order_reference.trim()
  ) {
    throw new Error("Unconfirmed Loopia order");
  }
  return result.order_reference;
}

export async function observeLoopiaOrder(
  reference: string,
  domain: string,
): Promise<{ status: "pending" | "deleted" } | { status: "registered"; customer: string }> {
  const order = struct(await loopiaRpc("getOrderStatus", reference));
  if (order.order_status === "DELETED") return { status: "deleted" };
  const customer = order.customer_number;
  if (order.order_status !== "PROCESSED" || typeof customer !== "string" || !customer.trim())
    return { status: "pending" };
  const entry = struct(await loopiaRpc("getDomain", customer, domain));
  return entry.domain === domain && entry.registered === 1
    ? { status: "registered", customer }
    : { status: "pending" };
}
