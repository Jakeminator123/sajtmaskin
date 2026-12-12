/**
 * Detaljtratten för direktlänken (2026-12-08): ren aggregering, ingen DB.
 * `getKostnadsfriStepFunnel` (kostnadsfri-step-stats.ts) läser stegraderna i
 * `page_views`, trattloggen och genereringsloggen och lämnar dem hit.
 *
 * Enheten är mottagaren (ett mejl-id i kohorten), som i resten av tratten.
 * Ett steg räknas som nått när mottagaren nått det eller ett senare steg, så att
 * tratten alltid faller och besök från före klickloggen inte ser ut att ha
 * hoppat över klicket. Stegen i `KOSTNADSFRI_DETAIL_DIRECT_STAGES` (frågorna,
 * sparad version och användbar sida) krävs inte för nästa steg och räknas bara
 * när de nåddes. Var mottagaren stannade är det sista steget den nådde.
 *
 * Sparad version och användbar sida är skilda händelser (kriterium B3): bara en
 * AI-genererad version räknas (`isAiGeneratedVersion`), aldrig skissen eller
 * annan importerad HTML.
 */
import type {
  KostnadsfriBuildLog,
  KostnadsfriBuildVersion,
  KostnadsfriFunnelFact,
} from "@/lib/db/services/kostnadsfri-funnel-events";
import type { KostnadsfriStepEvent } from "./analytics-paths";
import { isAiGeneratedVersion } from "./draft-version";
import type { KostnadsfriFunnelEvent } from "./funnel-events";
import { isQuickThemeId, QUICK_THEMES, quickThemeForIndustry } from "./quick-site-themes";
import {
  KOSTNADSFRI_DETAIL_CTAS,
  KOSTNADSFRI_DETAIL_DIRECT_STAGES,
  KOSTNADSFRI_DETAIL_STAGES,
  type KostnadsfriDetailRow,
  type KostnadsfriDetailStage,
  type KostnadsfriFunnelDetail,
} from "./step-funnel-contract";

export type FunnelDetailCohortMail = {
  messageId: string;
  slug: string;
  flowId: string;
  campaign: string | null;
  industry: string | null;
  industryTheme: string | null;
  acceptedAt: Date | null;
};

/** Byggfakta per kohortmejl, räknade med stegtrattens egna regler. */
export type FunnelDetailMailOutcome = {
  /** Mejlets `byggstart` och ett byggprojekt som hör till just det mejlet. */
  startedAttributed: boolean;
  /** completedEdits >= 1: en godkänd, befordrad AI-version som förbrukat en gratisändring. Sidan är då användbar. */
  firstBuildDone: boolean;
  /** Inbjudans kampanjkonto öppnade registreringsrutan (Ladda ner, GitHub eller Publicera). */
  registerOpened: boolean;
  accountSaved: boolean;
  /** Byggarchatten för det projektet, när den är känd. */
  chatId: string | null;
};

/** Återbesök: ett nytt besök minst så här långt efter det första. */
export const KOSTNADSFRI_REVISIT_GAP_MS = 30 * 60 * 1000;

const STAGE_INDEX = new Map(KOSTNADSFRI_DETAIL_STAGES.map((stage, index) => [stage, index]));
const stockholmDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit",
});

function emptyReached(): Record<KostnadsfriDetailStage, number> {
  return Object.fromEntries(KOSTNADSFRI_DETAIL_STAGES.map((stage) => [stage, 0])) as Record<KostnadsfriDetailStage, number>;
}

/** Median, avrundad till hela ms. null för en tom lista. */
export function medianMs(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

/** Temat mottagaren mötte: mejlets eget, annars förslagets sparade, annars registrets etikett. */
export function funnelIndustryKey(
  mail: Pick<FunnelDetailCohortMail, "industryTheme">,
  page: { industry?: string | null; extra_data?: unknown } | undefined,
): string {
  if (mail.industryTheme && isQuickThemeId(mail.industryTheme)) return mail.industryTheme;
  const template = (page?.extra_data as { quickDemo?: { site?: { template?: unknown } } } | null | undefined)
    ?.quickDemo?.site?.template;
  if (isQuickThemeId(template)) return template;
  const fromLabel = quickThemeForIndustry(page?.industry);
  if (fromLabel) return fromLabel;
  return page?.industry ? "original" : "okand";
}

function industryLabel(key: string): string {
  if (key === "okand") return "Okänd bransch";
  return isQuickThemeId(key) ? QUICK_THEMES[key].label : key;
}

type MailFacts = {
  events: Set<KostnadsfriFunnelEvent>;
  /** Per händelse: största värdet per besök. */
  values: Map<KostnadsfriFunnelEvent, number[]>;
  /** Första tidpunkt per besök med `sidvisning`. */
  visits: Date[];
};

export function buildKostnadsfriFunnelDetail(input: {
  cohort: readonly FunnelDetailCohortMail[];
  /** Första tidpunkt för en stegrad i `page_views` för mejlet, när den finns. */
  stepFirstAt: (messageId: string, step: KostnadsfriStepEvent) => Date | undefined;
  facts: readonly KostnadsfriFunnelFact[];
  available: boolean;
  complete: boolean;
  outcomes: ReadonlyMap<string, FunnelDetailMailOutcome>;
  buildLogs: ReadonlyMap<string, readonly KostnadsfriBuildLog[]> | null;
  /** Byggarchattens versioner; null eller utelämnad när de inte kunde läsas. */
  buildVersions?: ReadonlyMap<string, readonly KostnadsfriBuildVersion[]> | null;
  pages: ReadonlyMap<string, { industry?: string | null; extra_data?: unknown }>;
}): KostnadsfriFunnelDetail {
  const buildVersions = input.buildVersions ?? null;
  const cohort = new Map(input.cohort.map((mail) => [mail.messageId, mail]));
  const byMail = new Map<string, MailFacts>();
  const clicksByEnv = { production: 0, preview: 0, development: 0 };
  let outsideCohortRows = 0;
  for (const fact of input.facts) {
    if (fact.event === "klick") clicksByEnv[fact.env] += fact.rows;
    const mail = fact.messageId ? cohort.get(fact.messageId) : undefined;
    if (!mail || mail.slug !== fact.slug) {
      outsideCohortRows += fact.rows;
      continue;
    }
    let entry = byMail.get(mail.messageId);
    if (!entry) byMail.set(mail.messageId, (entry = { events: new Set(), values: new Map(), visits: [] }));
    entry.events.add(fact.event);
    if (fact.maxValue !== null) entry.values.set(fact.event, [...(entry.values.get(fact.event) ?? []), fact.maxValue]);
    if (fact.event === "sidvisning") entry.visits.push(fact.firstAt);
  }

  const has = (id: string, event: KostnadsfriFunnelEvent) => byMail.get(id)?.events.has(event) === true;
  const step = (id: string, event: KostnadsfriStepEvent) => input.stepFirstAt(id, event) !== undefined;
  const pressedBuild = (id: string) => has(id, "bygg-klick") || step(id, "bygge");
  const values = (id: string, event: KostnadsfriFunnelEvent) => byMail.get(id)?.values.get(event) ?? [];

  // Genereringsloggen efter mejlets byggstart, för det projekt som hör till mejlet.
  const buildRuns = (id: string): readonly KostnadsfriBuildLog[] | null => {
    const outcome = input.outcomes.get(id);
    const startedAt = input.stepFirstAt(id, "byggstart");
    if (!input.buildLogs || !outcome?.startedAttributed || !outcome.chatId || !startedAt) return null;
    return (input.buildLogs.get(outcome.chatId) ?? []).filter((log) => log.at.getTime() >= startedAt.getTime());
  };
  // AI-versioner i samma chatt efter mejlets byggstart. Skissen och annan importerad HTML räknas inte.
  const aiVersions = (id: string): readonly KostnadsfriBuildVersion[] => {
    const outcome = input.outcomes.get(id);
    const startedAt = input.stepFirstAt(id, "byggstart");
    if (!buildVersions || !outcome?.startedAttributed || !outcome.chatId || !startedAt) return [];
    return (buildVersions.get(outcome.chatId) ?? []).filter((version) =>
      isAiGeneratedVersion(version.editKind) && version.at.getTime() >= startedAt.getTime());
  };

  const reachedOf = (id: string): Record<KostnadsfriDetailStage, boolean> => {
    const outcome = input.outcomes.get(id);
    const runs = buildRuns(id);
    const versions = aiVersions(id);
    const pageUsable = outcome?.firstBuildDone === true || versions.some((version) => version.usable);
    return {
      accepted: true,
      clicked: has(id, "klick"),
      loaded: has(id, "sidvisning") || step(id, "alina"),
      answered: ([1, 2, 3] as const).some((p) =>
        has(id, `fraga${p}-svar`) || has(id, `fraga${p}-hopp`) || step(id, `fraga${p}-besvarad`) || step(id, `fraga${p}-hoppad`)),
      pressedBuild: pressedBuild(id),
      buildStarted: step(id, "byggstart"),
      // En lyckad körning i genereringsloggen skrivs först när versionen är sparad (`persistGenerationLog`).
      versionSaved: pageUsable || versions.length > 0 || runs?.some((run) => run.success) === true,
      pageUsable,
      registerOpened: outcome?.registerOpened === true,
      accountSaved: outcome?.accountSaved === true,
    };
  };
  const lastStage = (reached: Record<KostnadsfriDetailStage, boolean>): number => {
    let last = 0;
    KOSTNADSFRI_DETAIL_STAGES.forEach((stage, index) => {
      if (reached[stage]) last = index;
    });
    return last;
  };

  const reachedByMail = new Map(input.cohort.map((mail) => [mail.messageId, reachedOf(mail.messageId)]));
  const stageByMail = new Map(
    [...reachedByMail].map(([messageId, reached]) => [messageId, lastStage(reached)]),
  );
  const row = (key: string, label: string, mails: readonly FunnelDetailCohortMail[]): KostnadsfriDetailRow => {
    const reached = emptyReached();
    for (const mail of mails) {
      const last = stageByMail.get(mail.messageId) ?? 0;
      const own = reachedByMail.get(mail.messageId);
      for (const stage of KOSTNADSFRI_DETAIL_STAGES) {
        const counted = KOSTNADSFRI_DETAIL_DIRECT_STAGES.has(stage)
          ? own?.[stage] === true
          : (STAGE_INDEX.get(stage) ?? 0) <= last;
        if (counted) reached[stage] += 1;
      }
    }
    return { key, label, reached };
  };
  const grouped = (keyOf: (mail: FunnelDetailCohortMail) => { key: string; label: string }) => {
    const groups = new Map<string, { label: string; mails: FunnelDetailCohortMail[] }>();
    for (const mail of input.cohort) {
      const { key, label } = keyOf(mail);
      const group = groups.get(key) ?? { label, mails: [] };
      group.mails.push(mail);
      groups.set(key, group);
    }
    return [...groups.entries()].map(([key, group]) => row(key, group.label, group.mails));
  };
  const bySize = (a: KostnadsfriDetailRow, b: KostnadsfriDetailRow) =>
    b.reached.accepted - a.reached.accepted || a.label.localeCompare(b.label, "sv");

  const stoppedAt = emptyReached();
  for (const last of stageByMail.values()) stoppedAt[KOSTNADSFRI_DETAIL_STAGES[last]] += 1;

  const ids = input.cohort.map((mail) => mail.messageId);
  const count = (predicate: (id: string) => boolean) => ids.filter(predicate).length;
  const perMail = (pick: (id: string) => number | null) =>
    ids.map(pick).filter((value): value is number => value !== null);
  const sumOf = (list: readonly number[]) => (list.length ? list.reduce((a, b) => a + b, 0) : null);
  const minOf = (list: readonly number[]) => (list.length ? Math.min(...list) : null);

  const questions = ([1, 2, 3] as const).map((position) => {
    const shown = (id: string) => has(id, `fraga${position}-visad`);
    const answered = (id: string) => has(id, `fraga${position}-svar`) || step(id, `fraga${position}-besvarad`);
    const skipped = (id: string) => has(id, `fraga${position}-hopp`) || step(id, `fraga${position}-hoppad`);
    return {
      position,
      shown: count(shown),
      answered: count(answered),
      skipped: count(skipped),
      // Bygget får startas med frågor obesvarade (Alina väljer då), så den som
      // tryckte på byggknappen har inte lämnat frågan.
      leftHere: count((id) => shown(id) && !answered(id) && !skipped(id) && !pressedBuild(id)),
      medianMs: medianMs(perMail((id) => minOf([...values(id, `fraga${position}-svar`), ...values(id, `fraga${position}-hopp`)]))),
    };
  });

  const firstSuccess = (id: string) => buildRuns(id)?.find((run) => run.success) ?? null;
  const ctas = Object.fromEntries(KOSTNADSFRI_DETAIL_CTAS.map((cta) => [cta, count((id) => has(id, cta))])) as
    KostnadsfriFunnelDetail["ctas"];

  return {
    available: input.available,
    complete: input.complete,
    overall: row("all", "Alla", input.cohort),
    stoppedAt,
    questions,
    engagement: {
      visited: count((id) => (byMail.get(id)?.visits.length ?? 0) > 0),
      revisited: count((id) => {
        const times = (byMail.get(id)?.visits ?? []).map((at) => at.getTime());
        return times.length > 1 && Math.max(...times) - Math.min(...times) >= KOSTNADSFRI_REVISIT_GAP_MS;
      }),
      medianPageMs: medianMs(perMail((id) => sumOf(values(id, "sidtid")))),
      medianToBuildClickMs: medianMs(perMail((id) => minOf(values(id, "bygg-klick")))),
      voicePlayed: count((id) => has(id, "alina-rost")),
      voiceOff: count((id) => has(id, "alina-rost-av")),
      voiceFailed: count((id) => has(id, "alina-rost-fel")),
      peeked: count((id) => has(id, "alina-titta")),
      buildClickFailed: count((id) => has(id, "bygg-fel")),
      builderVisited: count((id) => has(id, "byggare-visad")),
      medianBuilderMs: medianMs(perMail((id) => sumOf(values(id, "byggare-tid")))),
      buildFailed: count((id) => {
        const runs = buildRuns(id);
        return Boolean(runs && runs.length > 0 && runs.every((run) => !run.success));
      }),
      medianBuildMs: medianMs(perMail((id) => {
        const run = firstSuccess(id);
        const startedAt = input.stepFirstAt(id, "byggstart");
        if (!run) return null;
        return run.durationMs ?? (startedAt ? run.at.getTime() - startedAt.getTime() : null);
      })),
      buildLogAvailable: input.buildLogs !== null,
      buildVersionsAvailable: buildVersions !== null,
    },
    ctas,
    byCampaign: grouped((mail) => mail.campaign
      ? { key: `kampanj:${mail.campaign}`, label: mail.campaign }
      : { key: `flode:${mail.flowId}`, label: mail.flowId ? `Flöde ${mail.flowId.slice(0, 48)}` : "Okänt flöde" }).sort(bySize),
    byIndustry: grouped((mail) => {
      const key = funnelIndustryKey(mail, input.pages.get(mail.slug));
      return { key, label: industryLabel(key) };
    }).sort(bySize),
    byDay: grouped((mail) => {
      const key = mail.acceptedAt ? stockholmDay.format(mail.acceptedAt) : "okand";
      return { key, label: key === "okand" ? "Okänd dag" : key };
    }).sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0)),
    clicksByEnv,
    outsideCohortRows,
  };
}
