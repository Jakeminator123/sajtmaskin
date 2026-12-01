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

export function describePostBuildOutcome(versionId: string, versionStatus: TerminalStatus | "superseded", baseVersionId?: string): string {
  const base = baseVersionId ? ` Bygget utgick från ${baseVersionId}.` : "";
  return `Byggresultat för version ${versionId}. Versionen är ${STATUS_LABEL[versionStatus]}.${base}`;
}

/**
 * Intern tur. Får inte tolkas som armering eller stopp (locked by test).
 *
 * `continuation` sätts bara när bygget som blev klart startades av agenten
 * själv under ett uppdrag med steg kvar (`takeMissionContinuation`). Då får
 * svaret agera direkt, och prompten säger det. Annars är det ett rent besked:
 * sammanfattningen efter ett bygge användaren själv beställde får aldrig
 * starta nästa.
 */
export function buildPostBuildDigestPrompt(input: {
  versionStatus: string;
  versionId?: string;
  baseVersionId?: string;
  actionId?: string;
  turnId?: string;
  continuation?: { remaining: number } | null;
}): string {
  const label = STATUS_LABEL[input.versionStatus] ?? input.versionStatus;
  const target = input.versionId ? ` Versionen är ${input.versionId}.` : "";
  const source = input.baseVersionId ? ` Basversionen var ${input.baseVersionId}.` : "";
  const attribution = input.actionId ? ` Åtgärds-ID ${input.actionId}${input.turnId ? ` för kundtur ${input.turnId}` : ""}.` : "";
  const head = `[Byggresultat] Builderturen är ${label} (status: ${input.versionStatus}).${target}${source}${attribution}` +
    " Beskriv bara utfallet för den här versionen och turen. Börja med att ange versionen när den finns." +
    " Håll dig till den angivna statusen och de uppgifter byggkontexten visar.";
  if (!input.continuation) {
    return (
      head +
      " Läs byggkontexten och svara kort på svenska, max tre meningar:" +
      " vad ändrades, och ETT konkret nästa steg som användaren kan be om." +
      " Starta inget bygge och fyll inget fält nu — bara ett kort besked."
    );
  }
  const steps =
    input.continuation.remaining === 1
      ? "ett automatiskt steg"
      : `${input.continuation.remaining} automatiska steg`;
  // «Granska» är med flit: ordet ger turen granskningsintention på servern
  // (`decideOpenClawRoutingIntent`), så [BUGGFYND] och tidslinjen följer med.
  // Utan dem kan agenten inte grunda en reparation i faktiska fynd.
  return (
    head +
    " Bygget startades av dig inom användarens uppdrag. Granska resultatet i byggkontexten och avgör:" +
    " Är uppdraget klart — svara kort på svenska, max tre meningar, med vad som ändrades" +
    " och ETT konkret nästa steg som användaren kan be om, utan action-block." +
    " Misslyckades bygget, stoppades det av kontrollerna, eller återstår en uttalad del av" +
    " uppdraget — säg i en mening vad du gör och lägg EXAKT ett action-block sist" +
    " (request_repair när det finns fynd att laga, annars start_build)." +
    ` Du har ${steps} kvar för uppdraget. Hitta inte på nya uppgifter: fortsätt bara med` +
    " det användaren bad om."
  );
}
