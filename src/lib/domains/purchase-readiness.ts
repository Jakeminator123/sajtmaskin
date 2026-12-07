/**
 * What still has to be in place before a customer can search, buy and connect
 * a .se domain here. Operator-facing: it names settings and their state, and
 * never returns a secret value.
 */

import { SECRETS } from "@/lib/config";
import { isAffirmativeEnvValue } from "@/lib/env-affirmative";
import { hasEnvVarEncryptionKey } from "@/lib/crypto/env-var-cipher";
import { resolveServerBillingMode } from "@/lib/billing/site-subscription-offer";
import { customerDomainWritesEnabled } from "@/lib/domains/customer-domain-flow";
import { loopiaTariffStatus } from "@/lib/domains/registrar/loopia-registrar";
import { domainIsFree, loopiaCredentials } from "@/lib/loopia/loopia-client";

/** The step of the customer journey a missing prerequisite stops. */
export type ReadinessStage = "search" | "purchase" | "connect";

export type ReadinessState = "ok" | "missing" | "unknown";

export interface ReadinessCheck {
  id: string;
  stage: ReadinessStage;
  label: string;
  state: ReadinessState;
  detail: string;
}

export interface DomainPurchaseReadiness {
  checks: ReadinessCheck[];
  stages: Record<ReadinessStage, boolean>;
  /** Loopia API methods the flow calls. Their checkboxes cannot be read over the API. */
  loopiaMethods: Record<ReadinessStage, string[]>;
}

export const LOOPIA_METHODS: Record<ReadinessStage, string[]> = {
  search: ["domainIsFree"],
  purchase: ["createNewAccount", "getOrderStatus", "getDomain"],
  connect: ["getSubdomains", "addSubdomain", "getZoneRecords", "addZoneRecord"],
};

// A name that is always registered, so the probe can only read and never reserves anything.
const PROBE_DOMAIN = "loopia.se";

function sek(ore: number): string {
  return (ore / 100).toLocaleString("sv-SE", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + " kr";
}

async function loginCheck(probe: boolean): Promise<ReadinessCheck> {
  const base = { id: "loopia_login", stage: "search" as const, label: "Inloggning mot Loopia" };
  if (!loopiaCredentials()) {
    return { ...base, state: "missing", detail: "Kan inte provas förrän användare och lösenord finns." };
  }
  if (!probe) {
    return { ...base, state: "unknown", detail: "Inte provad. Kör provet för att se om Loopia godkänner inloggningen." };
  }
  const status = await domainIsFree(PROBE_DOMAIN);
  if (status === "OK" || status === "DOMAIN_OCCUPIED") {
    return { ...base, state: "ok", detail: "Loopia svarade på en sökning. Inget köptes." };
  }
  return status === "AUTH_ERROR"
    ? { ...base, state: "missing", detail: "Loopia nekade inloggningen. Kontrollera lösenordet och att domainIsFree är ikryssad." }
    : { ...base, state: "unknown", detail: "Loopia svarade inte. Prova igen om en stund." };
}

function tariffCheck(): ReadinessCheck {
  const base = { id: "loopia_tariff", stage: "purchase" as const, label: "Avtalat pris (LOOPIA_SE_RESELLER_TARIFF)" };
  const tariff = loopiaTariffStatus();
  if (tariff.state === "missing") {
    return { ...base, state: "missing", detail: "Saknas. Utan avtalat pris visas bara ett ungefärligt pris och inget kan köpas." };
  }
  if (tariff.state === "invalid") {
    return { ...base, state: "missing", detail: "Går inte att läsa. Värdet ska vara JSON med agreement, validThrough, registrationOre och renewalOre." };
  }
  const prices = "Registrering " + sek(tariff.registrationOre) + ", förnyelse " + sek(tariff.renewalOre) + " före påslag.";
  return tariff.state === "expired"
    ? { ...base, state: "missing", detail: "Avtalet gick ut " + tariff.validThrough + ". " + prices }
    : { ...base, state: "ok", detail: "Gäller till och med " + tariff.validThrough + ". " + prices };
}

function setting(
  id: string,
  stage: ReadinessStage,
  label: string,
  present: boolean,
  missing: string,
  ok = "Klart.",
): ReadinessCheck {
  return { id, stage, label, state: present ? "ok" : "missing", detail: present ? ok : missing };
}

export async function resolveDomainPurchaseReadiness(
  options: { probe?: boolean } = {},
): Promise<DomainPurchaseReadiness> {
  const credentials = loopiaCredentials();
  const billingMode = resolveServerBillingMode(SECRETS.stripeSecretKey);

  const checks: ReadinessCheck[] = [
    setting(
      "loopia_credentials",
      "search",
      "Loopia-användare och lösenord",
      Boolean(credentials),
      "Saknas. Lägg in LOOPIA_API_USER och LOOPIA_API_PASSWORD.",
      "Finns i miljön.",
    ),
    await loginCheck(Boolean(options.probe)),
    tariffCheck(),
    setting(
      "purchase_flag",
      "purchase",
      "Köp påslaget (SAJTMASKIN_DOMAIN_PURCHASE)",
      isAffirmativeEnvValue(process.env.SAJTMASKIN_DOMAIN_PURCHASE),
      "Avstängt. Slå på först inför ett godkänt provköp.",
      "Påslaget.",
    ),
    setting(
      "stripe_live",
      "purchase",
      "Stripe i skarpt läge",
      billingMode === "live",
      billingMode === "test"
        ? "Miljön har en testnyckel. Domänköp kräver den skarpa nyckeln."
        : "STRIPE_SECRET_KEY saknas.",
    ),
    setting(
      "stripe_webhook",
      "purchase",
      "Stripe-webhook (STRIPE_WEBHOOK_SECRET)",
      Boolean(SECRETS.stripeWebhookSecret),
      "Saknas. Registreringen startar när Stripe bekräftar betalningen.",
    ),
    setting(
      "holder_encryption",
      "purchase",
      "Kryptering av innehavaruppgifter (ENV_VAR_ENCRYPTION_KEY)",
      hasEnvVarEncryptionKey(),
      "Saknas. Innehavarens uppgifter sparas bara krypterade.",
    ),
    setting(
      "order_worker",
      "purchase",
      "Orderuppföljning (CRON_SECRET)",
      Boolean(process.env.CRON_SECRET?.trim()),
      "Saknas. Jobbet som följer ordern hos Loopia kan inte köras.",
    ),
    setting(
      "dns_writes",
      "connect",
      "Koppling till sajten (SAJTMASKIN_CUSTOMER_DOMAIN_WRITES)",
      customerDomainWritesEnabled(),
      "Avstängt. Ingen domän kan kopplas till en sajt här, varken köpt eller egen.",
      "Påslaget.",
    ),
  ];

  const ready = (stage: ReadinessStage) =>
    checks.filter((check) => check.stage === stage).every((check) => check.state !== "missing");
  const search = ready("search");
  const purchase = search && ready("purchase");
  return {
    checks,
    // Connecting is one gate for every domain (linkCustomerDomain), bought here or not.
    stages: { search, purchase, connect: ready("connect") },
    loopiaMethods: LOOPIA_METHODS,
  };
}
