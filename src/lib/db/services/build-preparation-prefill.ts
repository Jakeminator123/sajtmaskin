import { basisFromQuickStart, quickStartPrefillSaveId } from "@/lib/builder/preparation/prefill-quick-start";
import type { PreparationDraftPayload } from "@/lib/builder/preparation/types";
import { readPreparationDraft, savePreparationDraft, type PreparationOwner } from "./build-preparation";
import { readQuickStartPrefill } from "./kostnadsfri-preparation-prefill";

/**
 * The mail customer's prefill (leverans 5, PR O), for a project that has no
 * draft yet: the first time the customer comes to the preparation, the
 * company's answers from the proposal page become revision 1, written by
 * `"prefill"`.
 *
 * It only ever creates the first draft (`baseRevision: null`, an insert that
 * writes nothing when a draft exists), so it never touches a draft the
 * customer saved or one that was confirmed. Its save id is derived from the
 * start, so two tabs or a reload that prefill at once write one draft: the
 * second insert finds the first and answers with the same revision. Whatever
 * draft stands afterwards (the prefill, or the customer's own save that got
 * there first) is read back and returned. `null` when the project has no
 * mail start to prefill from.
 *
 * Throws when a read or the save fails; the caller treats that as «no
 * prefill», never as a reason to refuse the preparation.
 */
export async function prefillPreparationFromQuickStart(owner: PreparationOwner): Promise<PreparationDraftPayload | null> {
  const input = await readQuickStartPrefill(owner);
  if (!input) return null;
  const basis = basisFromQuickStart(input);
  if (!basis) return null;
  await savePreparationDraft(owner, {
    baseRevision: null,
    saveId: quickStartPrefillSaveId(input.record.id),
    by: "prefill",
    basis,
  });
  return readPreparationDraft(owner);
}
