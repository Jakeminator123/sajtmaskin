"use client";

/**
 * Del 2 av förberedelsen (L5b PR M): företagets uppgifter och kraven.
 * Uppgifterna sparas där de alltid sparas (`project_data.meta.business`);
 * kraven är en del av byggunderlaget och speglas av `usePreparation`.
 * Alinas kolumn (L5c PR N) står under flikarna i `PreparationPanel`, så att
 * ett flikbyte aldrig avbryter hennes svar; hennes kort hamnar här som förslag.
 */
import { BusinessFactsSection, type SourceContact } from "@/components/projects/BusinessFactsSection";
import type { PreparationController } from "@/lib/builder/preparation/use-preparation";
import { RequirementsEditor } from "./RequirementsEditor";
import { sketchAddresses } from "@/lib/builder/preparation/sketch-addresses";

export interface PrepCompanyPartProps {
  sourceContact?: SourceContact;
  projectId: string;
  controller: Pick<PreparationController, "basis" | "update" | "refresh">;
  disabled?: boolean;
}

export function PrepCompanyPart({ projectId, controller, sourceContact, disabled = false }: PrepCompanyPartProps) {
  return (
    <div className="space-y-6">
      <section aria-labelledby="prep-company-facts">
        <h3 id="prep-company-facts" className="text-foreground mb-1 text-sm font-semibold tracking-tight">
          Om företaget
        </h3>
        <p className="text-muted-foreground mb-3 text-xs leading-relaxed">
          Öppettider och kontakt som sajten ska visa. Sparas på projektet.
        </p>
        <BusinessFactsSection
          projectId={projectId}
          hasLiveVersion={false}
          support="unknown"
          mode="preparation"
          sourceContact={sourceContact}
          sketchAddresses={sketchAddresses(controller.basis.sketch)}
          onSaved={() => void controller.refresh()}
        />
      </section>
      <section aria-labelledby="prep-company-requirements">
        <h3 id="prep-company-requirements" className="text-foreground mb-1 text-sm font-semibold tracking-tight">
          Krav på sajten
        </h3>
        <p className="text-muted-foreground mb-3 text-xs leading-relaxed">
          Skriv med egna ord. Bara det som står här följer med till bygget.
        </p>
        <RequirementsEditor
          requirements={controller.basis.requirements}
          suggestions={controller.basis.suggestions}
          disabled={disabled}
          onChange={(requirements) => controller.update({ requirements })}
        />
      </section>
    </div>
  );
}
