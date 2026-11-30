import { getVariantsForScaffold } from "../gen/scaffold-variants/registry";
import {
  classifyVariantTemplateCandidate,
  getVariantTemplateManifestMetadata,
  type VariantTemplateCandidateEligibility,
} from "../gen/scaffold-variants/template-inspiration";
import {
  getVariantTemplateReviewMetadata,
  resolveVariantTemplateAddendum,
  type VariantTemplateAddendumResolution,
} from "../gen/scaffold-variants/variant-template-addendum";
import { getAllScaffolds } from "../gen/scaffolds/registry";
import archives from "../templates/template-blob-manifest.json";
import { getTemplateById } from "../templates/template-data";
import { getStarterFacts } from "./scaffold-facts";

const archiveById = new Map(archives.templates.map((row) => [row.id, row]));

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
  const archive = archiveById.get(id);
  const eligibility = classifyVariantTemplateCandidate(id);
  const { state, structuralReferences } = resolveVariantTemplateAddendum(id);

  return {
    id,
    title: metadata?.title ?? null,
    category: metadata?.category ?? null,
    still: metadata?.stillImageUrl ?? null,
    importCatalogId: getTemplateById(id)?.id ?? null,
    archiveListed: Boolean(archive?.archiveUrl),
    archiveSizeBytes: archive?.archiveSizeBytes ?? null,
    eligibility,
    availability: templateAvailability(eligibility, state, metadata?.previewFits),
    addendum: state,
    ...getVariantTemplateReviewMetadata(id),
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
      ...getStarterFacts(scaffold),
      variants: getVariantsForScaffold(scaffold.id).map((variant) => ({
        id: variant.id,
        label: variant.label,
        motif: variant.signatureMotif,
        colorMode: variant.colorMode,
        keywords: variant.keywords,
        promptHints: variant.promptHints,
        themeTokens: variant.themeTokens ?? null,
        fontPairings: variant.fontPairings,
        layouts: variant.signaturePatterns?.layouts ?? [],
        motifs: variant.signaturePatterns?.motifs ?? [],
        templates: (variant.sourceTemplateIds ?? []).map(projectTemplate),
      })),
    })),
  };
}

export type InitCatalog = ReturnType<typeof buildInitCatalog>;
