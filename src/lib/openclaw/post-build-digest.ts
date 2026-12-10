import { POST_BUILD_DIGEST_PREFIX } from "./agent-message-kind";
import type { ParsedOpenClawMessage } from "./text-field-actions";

/**
 * «Nästa bästa steg» efter ett bygge.
 *
 * När en builder-tur når ett terminalt läge väcks Sajtagenten en gång med en
 * kort intern tur (`[Byggresultat]`) och svarar med vad som ändrades och ett
 * förslag på nästa steg. Ersätter den gamla tips-popovern
 * (`/api/openclaw/tips` + `TipCard`): samma inställning, men svaret hamnar i
 * den gemensamma chatten där det hör hemma.
 *
 * En väckning kräver en sparad version från byggströmmen och terminal
 * status för just den versionen. Sidladdning, navigering, planer och avvisade
 * turer ger ingen väckning.
 */

export interface PostBuildDigestSnapshot {
  chatId: string | null;
  activeVersionId: string | null;
  versionStatus: string | null;
  versionIsLatest: boolean;
  isStreaming: boolean;
}

export interface PostBuildDigestInput {
  next: PostBuildDigestSnapshot;
  /** Inställningen «Sajtagenten kommenterar efter bygget». */
  enabled: boolean;
  agentStreaming: boolean;
  /** En armerad continuation-watch är aktiv — den väcker agenten själv. */
  continuationActive: boolean;
  /** Version som redan fått sin digest i den här sessionen. */
  lastDigestVersionId: string | null;
  /** The version written by the stream whose result is being reported. */
  savedVersionId: string | null;
}

export type PostBuildDigestDecision =
  | { kind: "idle" }
  | { kind: "digest"; versionId: string; versionStatus: string };

type TerminalStatus = "ready" | "promoted" | "degraded" | "failed" | "blocked";
const TERMINAL_STATUSES = new Set<string>(["ready", "promoted", "degraded", "failed", "blocked"]);

export function isTerminalPostBuildStatus(status: string | null): status is TerminalStatus {
  return status !== null && TERMINAL_STATUSES.has(status);
}

export function canConsiderPostBuildRepair(status: string): boolean {
  return status === "failed" || status === "blocked";
}

export function decidePostBuildDigest(input: PostBuildDigestInput): PostBuildDigestDecision {
  const { next } = input;
  if (!input.enabled) return { kind: "idle" };
  if (input.agentStreaming || input.continuationActive) return { kind: "idle" };
  if (!next.chatId || !next.activeVersionId || !next.versionStatus) return { kind: "idle" };
  if (next.isStreaming || !next.versionIsLatest) return { kind: "idle" };
  if (!isTerminalPostBuildStatus(next.versionStatus)) return { kind: "idle" };
  if (input.lastDigestVersionId === next.activeVersionId) return { kind: "idle" };
  if (next.activeVersionId !== input.savedVersionId) return { kind: "idle" };
  return { kind: "digest", versionId: next.activeVersionId, versionStatus: next.versionStatus };
}

const STATUS_LABEL: Record<string, string> = {
  ready: "klar",
  promoted: "klar och godkänd",
  degraded: "klar men med anmärkningar",
  failed: "misslyckad",
  blocked: "stoppad av kontrollerna",
  superseded: "ersatt av en nyare version",
};

/**
 * Ändringsskyddet backade hela följdändringen, så ingen ny version skapades
 * och basen är kvar (`describeRevertedChange` i `turn-summary.ts`, via `done`,
 * ägarbeslut 2026-12-10). Resultatraden gäller då basen; statusen
 * säger bara hur basen klarade kontrollerna; «klar» om den var fel besked
 * (nattbyggena 1 och 27, 2026-12-09).
 */
export type ChangeNotApplied = { reason: string };

const UNCHANGED_LABEL = "densamma som förut eftersom ändringen inte kunde genomföras";

function outcomeLabel(versionStatus: string, changeNotApplied?: ChangeNotApplied | null): string {
  if (changeNotApplied && (versionStatus === "ready" || versionStatus === "promoted" || versionStatus === "degraded")) {
    return UNCHANGED_LABEL;
  }
  return STATUS_LABEL[versionStatus] ?? versionStatus;
}

export function describePostBuildOutcome(
  versionId: string,
  versionStatus: TerminalStatus | "superseded",
  baseVersionId?: string,
  changeNotApplied?: ChangeNotApplied | null,
): string {
  const base = baseVersionId ? ` Bygget utgick från ${baseVersionId}.` : "";
  return `Byggresultat för version ${versionId}. Versionen är ${outcomeLabel(versionStatus, changeNotApplied)}.${base}`;
}

/**
 * Resultatraden skrivs för modellen: den behöver versions-id:n för att veta
 * vilket bygge raden gäller. Kunden behöver bara beskedet. Returnerar texten
 * utan id:n, eller `null` om raden inte är en resultatrad.
 */
export function customerFacingBuildOutcome(content: string): string | null {
  // Bara de meningar koden själv skriver (`describePostBuildOutcome`,
  // `describeRejectedPostBuildAction`). Ett svar från modellen som råkar börja
  // likadant är ett vanligt svar och behåller sin bubbla och sitt åtgärdskort.
  const match = /^Byggresultat för (?:version \S+|kundturen)\. (Versionen är [^.\n]+\.|(?:Alina|Sajtagenten) avvisade den föreslagna åtgärden\.)(?: Bygget utgick från \S+\.)?$/u.exec(content.trim());
  return match?.[1] ?? null;
}

export function rejectPostBuildAction(
  parsed: Pick<ParsedOpenClawMessage, "action" | "actionError">,
  repairAllowed: boolean,
): boolean {
  return parsed.action
    ? parsed.action.type !== "request_repair" || !repairAllowed
    : Boolean(parsed.actionError);
}

export function describeRejectedPostBuildAction(versionId?: string | null): string {
  const subject = versionId ? `Byggresultat för version ${versionId}.` : "Byggresultat för kundturen.";
  return `${subject} Alina avvisade den föreslagna åtgärden.`;
}

/** En byggsammanfattning kan bara föra vidare en verifierad reparation. */
export function buildPostBuildDigestPrompt(input: {
  versionStatus: string;
  versionId?: string;
  baseVersionId?: string;
  actionId?: string;
  turnId?: string;
  repairDiagnosis?: string | null;
  changeNotApplied?: ChangeNotApplied | null;
}): string {
  const label = outcomeLabel(input.versionStatus, input.changeNotApplied);
  const target = input.versionId ? ` Versionen är ${input.versionId}.` : "";
  const source = input.baseVersionId ? ` Basversionen var ${input.baseVersionId}.` : "";
  const attribution = input.actionId ? ` Åtgärds-ID ${input.actionId}${input.turnId ? ` för kundtur ${input.turnId}` : ""}.` : "";
  const head = `${POST_BUILD_DIGEST_PREFIX} Builderturen är ${label} (status: ${input.versionStatus}).${target}${source}${attribution}` +
    " Beskriv bara utfallet för den här versionen och turen. Börja med att ange versionen när den finns." +
    " Håll dig till den angivna statusen och de uppgifter byggkontexten visar.";
  if (label === UNCHANGED_LABEL && input.changeNotApplied) {
    // Kunden bad om en ändring och fick en kopia av basen. Inget beröm och
    // ingen fråga om nästa rättning: beskedet är att ändringen inte gjordes.
    return head +
      ` Byggkvittots förklaring: «${input.changeNotApplied.reason}»` +
      " Säg på svenska, högst tre meningar, att ändringen inte genomfördes och varför, och fråga om kunden vill försöka på ett annat sätt." +
      " Beröm inget och påstå inte att något på sajten blev annorlunda." +
      " Gör ingenting själv. Starta inget bygge och fyll inget fält nu. Svara utan action-block.";
  }
  if (!canConsiderPostBuildRepair(input.versionStatus)) {
    // En lyckad version: en kort genomläsning med konkret beröm och en eller
    // två frågor om vad som kan rättas härnäst. Hon gör inget själv. Orden är
    // valda så att turen behåller sin billiga routning och kodkontext
    // (`chat-context-policy.ts` läser t.ex. «granska», «fel» och «färg»).
    return head +
      " Titta på den nya versionen i byggkontexten och svara kort på svenska, högst fyra meningar." +
      " Ge först ett konkret beröm för något som faktiskt blev bra i den här versionen: nämn vad, inte bara att den blev snygg." +
      (input.versionStatus === "degraded" ? " Nämn anmärkningen från kontrollerna med en mening." : "") +
      " Ställ sedan en eller två korta frågor om det som fortfarande ser svagt ut, i formen «Ska vi inte också rätta …?»," +
      " och bara om byggkontexten visar något konkret. Annars räcker berömmet." +
      " Gör ingenting själv. Starta inget bygge och fyll inget fält nu. Svara utan action-block.";
  }
  if (!input.repairDiagnosis) {
    return head +
      " Läs byggkontexten och svara kort på svenska, max tre meningar." +
      " Beskriv utfallet och erbjud vid behov ett nästa steg som användaren kan be om." +
      " Starta inget bygge och fyll inget fält nu. Svara utan action-block.";
  }

  return head +
    " Granska enbart den verifierade diagnosen nedan för aktuell filrevision." +
    " Om fyndet blockerar den ursprungliga beställningen, beskriv det kort och lägg ett request_repair-block sist." +
    " Om fyndet är oklart, förklara vad som blockerar utan action-block." +
    `\n\n[Verifierad diagnos]\n${input.repairDiagnosis}\n[/Verifierad diagnos]`;
}
