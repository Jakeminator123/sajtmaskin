/**
 * Registreringen vid åtgärd i admins tratt (ägarbeslut 2026-12-08: «ja,
 * registreringshändelserna ska synas i /admin»). Ren aggregering, ingen DB:
 * `getKostnadsfriStepFunnel` läser stegen i `page_views`
 * (`/registrering-kampanj/*`, campaign-register-events.ts) och lämnar dem hit.
 *
 * Enheten är kampanjkontot, och varje inbjudan har ett. Raden knyts till
 * inbjudan genom kampanjkontots e-post; en rad vars konto inte är en känd
 * inbjudans kampanjkonto räknas bara som okopplad.
 */
import type { CampaignRegisterStage } from "@/lib/analytics/campaign-register-events";
import { CAMPAIGN_REGISTER_INTENTS, type CampaignRegisterIntent } from "./campaign-account";
import type {
  KostnadsfriRegistrationCounts,
  KostnadsfriRegistrationFunnel,
  KostnadsfriRegistrationScope,
} from "./step-funnel-contract";

/** En grupp ur `page_views`: samma steg, åtgärd och konto. */
export type CampaignRegisterFact = {
  stage: CampaignRegisterStage;
  intent: CampaignRegisterIntent | null;
  /** Inbjudan vars kampanjkonto skrev raden; null när kontot inte är känt. */
  slug: string | null;
  rows: number;
};

const COUNT_KEY: Readonly<Record<CampaignRegisterStage, keyof KostnadsfriRegistrationCounts>> = {
  visad: "opened",
  klar: "done",
  aterupptagen: "resumed",
};

function emptyScope(): KostnadsfriRegistrationScope {
  return {
    byIntent: Object.fromEntries(
      CAMPAIGN_REGISTER_INTENTS.map((intent) => [intent, { opened: 0, done: 0, resumed: 0 }]),
    ) as Record<CampaignRegisterIntent, KostnadsfriRegistrationCounts>,
    doneWithoutIntent: 0,
    total: { opened: 0, done: 0, resumed: 0 },
  };
}

function buildScope(
  facts: readonly CampaignRegisterFact[],
  include: (slug: string) => boolean,
): KostnadsfriRegistrationScope {
  const seen = new Map<string, Set<string>>();
  const firstTime = (key: string, slug: string) => {
    const slugs = seen.get(key) ?? new Set<string>();
    seen.set(key, slugs);
    if (slugs.has(slug)) return false;
    slugs.add(slug);
    return true;
  };
  const scope = emptyScope();
  for (const fact of facts) {
    if (fact.slug === null || !include(fact.slug)) continue;
    const key = COUNT_KEY[fact.stage];
    if (firstTime(`total:${fact.stage}`, fact.slug)) scope.total[key] += 1;
    if (fact.intent) {
      if (firstTime(`${fact.intent}:${fact.stage}`, fact.slug)) scope.byIntent[fact.intent][key] += 1;
    } else if (fact.stage === "klar" && firstTime("klar-utan-atgard", fact.slug)) {
      scope.doneWithoutIntent += 1;
    }
  }
  return scope;
}

/** Inbjudningar vars kampanjkonto öppnade registreringsrutan. */
export function registerOpenedSlugs(facts: readonly CampaignRegisterFact[]): Set<string> {
  return new Set(
    facts.flatMap((fact) => (fact.stage === "visad" && fact.slug !== null ? [fact.slug] : [])),
  );
}

export function buildKostnadsfriRegistrationFunnel(input: {
  /** null när stegen inte kunde läsas. */
  facts: readonly CampaignRegisterFact[] | null;
  complete: boolean;
  /** Inbjudningar vars bygge hör till ett mejl i direktlänkens kohort. */
  cohortSlugs: ReadonlySet<string>;
}): KostnadsfriRegistrationFunnel {
  if (input.facts === null) {
    return { available: false, complete: false, all: emptyScope(), cohort: emptyScope(), unlinkedRows: 0 };
  }
  const facts = input.facts;
  return {
    available: true,
    complete: input.complete,
    all: buildScope(facts, () => true),
    cohort: buildScope(facts, (slug) => input.cohortSlugs.has(slug)),
    unlinkedRows: facts.reduce((sum, fact) => sum + (fact.slug === null ? fact.rows : 0), 0),
  };
}
