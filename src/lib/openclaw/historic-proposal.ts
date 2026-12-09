/**
 * Alinas förslag ur en tidigare session (`start_build`, `apply_quick_edit`).
 *
 * En rad från historiken kör aldrig av sig själv. Den får ändå gå att
 * godkänna när förslaget fortfarande gäller: samma chatt, samma version som
 * förslaget gjordes mot, den versionen är den senaste och inget bygge pågår.
 * Klientens bedömning styr bara vad kortet visar; servern prövar basversionen
 * och byggläset igen vid godkännandet (409 `stale_base_version`,
 * `stale_base_revision`, `generation_in_progress`).
 *
 * Ett förslag som inte går att godkänna får inte bli en återvändsgränd: kortet
 * säger det, och Alina får samma besked i sin kontext så hon inte ber kunden
 * godkänna något som saknar knapp.
 */
import type { OpenClawBuilderTarget } from "./builder-target";
import type { OpenClawMessage } from "./openclaw-store";
import { parseOpenClawMessage } from "./text-field-actions";

export interface LiveBuilderView {
  chatId: string | null;
  activeVersionId: string | null;
  versionIsLatest: boolean;
  isStreaming: boolean;
}

/**
 * - `valid`: kan godkännas (servern prövar igen).
 * - `stale`: sajten har en nyare version, eller förslaget saknar versionsbindning.
 * - `busy`: ett bygge pågår i chatten; avgörs när det är klart.
 * - `unknown`: buildern har ännu inte sagt vilken version som visas.
 */
export type HistoricProposalState = "valid" | "stale" | "busy" | "unknown";

export function historicProposalState(
  target: OpenClawBuilderTarget | null | undefined,
  live: LiveBuilderView | null,
): HistoricProposalState {
  if (!target) return "stale";
  if (!live?.chatId || !live.activeVersionId) return "unknown";
  if (live.chatId !== target.chatId) return "stale";
  if (live.isStreaming) return "busy";
  return live.activeVersionId === target.versionId && live.versionIsLatest ? "valid" : "stale";
}

/** Förslag som väntar på kundens godkännande när de inte körs direkt. */
export function isApprovableProposalType(type: string | undefined): type is "start_build" | "apply_quick_edit" {
  return type === "start_build" || type === "apply_quick_edit";
}

export const STALE_PROPOSAL_MODEL_NOTE =
  "[Förslagets läge] Kortet för det här förslaget går inte att använda längre: sajten har en nyare version än den förslaget gjordes mot. Hänvisa inte kunden till kortet eller be om godkännande av det. Syns ändringen inte redan på sajten och vill kunden ha den: lägg ett nytt förslag mot dagens version.";

/**
 * Anteckning till modellen för ett eget tidigare svar vars förslag inte längre
 * går att godkänna. Tom sträng när förslaget gäller, har körts (kvitto) eller
 * när dagens version är okänd. `versionIsLatest: false` (kunden tittar på en
 * äldre version) gör förslaget lika ogiltigt som kortet gör.
 */
export function staleProposalModelNote(
  message: Pick<OpenClawMessage, "id" | "role" | "content" | "builderTarget" | "hydrated" | "quickEditReceipt">,
  view: { activeVersionId: unknown; versionIsLatest?: boolean },
): string {
  const { activeVersionId, versionIsLatest } = view;
  if (message.role !== "assistant" || typeof activeVersionId !== "string" || !activeVersionId) return "";
  if (message.quickEditReceipt?.actionId === message.id) return "";
  if (!isApprovableProposalType(parseOpenClawMessage(message.content).action?.type)) return "";
  const target = message.builderTarget;
  if (!target) return message.hydrated ? `\n\n${STALE_PROPOSAL_MODEL_NOTE}` : "";
  return target.versionId === activeVersionId && versionIsLatest !== false
    ? ""
    : `\n\n${STALE_PROPOSAL_MODEL_NOTE}`;
}
