import { getVariantsForScaffold } from "../gen/scaffold-variants/registry";
import {
  classifyVariantTemplateCandidate,
  getVariantTemplateManifestMetadata,
  type VariantTemplateCandidateEligibility,
} from "../gen/scaffold-variants/template-inspiration";
import {
  resolveVariantTemplateAddendum,
  type VariantTemplateAddendumResolution,
} from "../gen/scaffold-variants/variant-template-addendum";
import { getAllScaffolds } from "../gen/scaffolds/registry";

type TemplateAvailability = "preview-fit" | "preview-fallback" | "disabled" | "ineligible";

function templateAvailability(
  eligibility: VariantTemplateCandidateEligibility,
  state: VariantTemplateAddendumResolution["state"],
  previewFits: boolean | null | undefined,
): TemplateAvailability {
  if (eligibility !== "eligible") return "ineligible";
  if (state === "disabled") return "disabled";
  return previewFits === false ? "preview-fallback" : "preview-fit";
}

function projectTemplate(id: string) {
  const metadata = getVariantTemplateManifestMetadata(id);
  const eligibility = classifyVariantTemplateCandidate(id);
  const { state, structuralReferences } = resolveVariantTemplateAddendum(id);

  return {
    id,
    title: metadata?.title ?? null,
    category: metadata?.category ?? null,
    still: metadata?.stillImageUrl ?? null,
    eligibility,
    availability: templateAvailability(eligibility, state, metadata?.previewFits),
    addendum: state,
    paths: (structuralReferences ?? []).map(({ path }) => path),
  };
}

/** Static view of configured candidates and their runtime eligibility. */
export function buildInitCatalog() {
  return {
    scaffolds: getAllScaffolds().map((scaffold) => ({
      id: scaffold.id,
      label: scaffold.label,
      description: scaffold.description,
      files: scaffold.files.map(({ path }) => path),
      variants: getVariantsForScaffold(scaffold.id).map((variant) => ({
        id: variant.id,
        label: variant.label,
        motif: variant.signatureMotif,
        templates: (variant.sourceTemplateIds ?? []).map(projectTemplate),
      })),
    })),
  };
}

export type InitCatalog = ReturnType<typeof buildInitCatalog>;
