import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import { CanvasInputError, inspectInit } from "@/app/demo/builder/canvas/inspect-init";
import type { StudioDesign, StudioProposal } from "@/app/demo/_lib/studio-order";
import { getVariantsForScaffold } from "@/lib/gen/scaffold-variants/registry";

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV === "production") return new Response(null, { status: 404 });
  const body = await readRequestJsonWithLimit<unknown>(request, 48_000);
  if (!body.ok) return new Response(null, { status: body.reason === "too_large" ? 413 : 400 });
  try {
    const plan = await inspectInit(body.value, { confirmedBuildChoices: true });
    const variants = getVariantsForScaffold(plan.scaffold?.id);
    const designs: StudioDesign[] = variants.map((variant) => ({
      id: variant.id, scaffoldId: variant.scaffoldId, label: variant.label,
      headingFont: variant.fontPairings[0]?.heading ?? "Inter",
      bodyFont: variant.fontPairings[0]?.body ?? "Inter",
      dark: variant.colorMode === "dark",
      colors: variant.themeTokens ?? {},
    }));
    // A hash breaks unscored ties in generation. It is not evidence for a recommendation.
    const recommended = plan.variantMatch.source === "hash" ? variants.find((v) => v.default) ?? plan.variant : plan.variant;
    const first = designs.find((d) => d.id === recommended?.id);
    const alternative = designs.find((d) => d.id !== first?.id && d.headingFont !== first?.headingFont && d.dark === first?.dark)
      ?? designs.find((d) => d.id !== first?.id && d.headingFont !== first?.headingFont);
    const result: StudioProposal = {
      designs, suggestedId: first?.id ?? null, alternativeId: alternative?.id ?? null,
      dossierLabels: plan.dossiers.selected.map((d) => d.label),
      deferred: plan.dossiers.deferred,
      routes: plan.routes.routes.map((route) => route.path),
    };
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof CanvasInputError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
