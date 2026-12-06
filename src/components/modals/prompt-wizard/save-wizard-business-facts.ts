/**
 * Saves the wizard's Företagsuppgifter (H15) on the portal's own path,
 * `PATCH /api/projects/[id]/preferences` → `project_data.meta.business`, before
 * the build starts, so the first Deep Brief and codegen read them.
 *
 * Kept apart from the wizard modal so the landing pages can call it without
 * loading the lazily imported wizard.
 */
import { toast } from "sonner";
import type { BusinessFactsInput } from "@/lib/projects/business-facts-schema";
import { saveProjectBusinessFacts } from "@/lib/projects/project-client";

export const WIZARD_BUSINESS_FACTS_SAVE_FAILED =
  "Kontaktuppgifterna kunde inte sparas, så bygget startar utan dem. Lägg till dem under Företagsuppgifter i projektet.";

/**
 * Never throws: a failed save must not stop the order. The customer still gets
 * the build, and a message that says the facts are missing and where to add them.
 */
export async function saveWizardBusinessFacts(
  projectId: string,
  facts: BusinessFactsInput | null | undefined,
): Promise<void> {
  if (!facts) return;
  try {
    await saveProjectBusinessFacts(projectId, facts);
  } catch (error) {
    console.error("[wizard] Could not save business facts:", error);
    toast.error(WIZARD_BUSINESS_FACTS_SAVE_FAILED, { duration: 12_000 });
  }
}
