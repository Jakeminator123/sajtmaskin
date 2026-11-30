import {
  DEFAULT_INIT_BUILD_CHOICES,
  SITE_TYPE_SCAFFOLD_IDS,
  type InitBuildChoices,
  type SiteTypeChoice,
} from "@/lib/builder/init-build-choices";
import type { GuidedBuildInput } from "@/lib/builder/guided-build-choices";
import type { StudioPageOutline } from "@/lib/builder/studio-page-outline";
import type { SiteVersion } from "./mock-data";

export type StudioDesign = {
  id: string;
  label: string;
  scaffoldId: string;
  headingFont: string;
  bodyFont: string;
  dark: boolean;
  colors: { background?: string; foreground?: string; primary?: string; primaryForeground?: string; card?: string; mutedForeground?: string; border?: string };
};
export type VisitorAccess = "open" | "account";
export type StudioFeature = { id: string; label: string; status: string };
export type SketchChoices = {
  idea: string;
  requests: string[];
  headline?: string;
  access?: VisitorAccess;
  design?: StudioDesign;
  scaffold?: { id: string; label: string };
  features?: StudioFeature[];
  pageOutline?: StudioPageOutline;
};
export type StudioProposal = {
  designs: StudioDesign[];
  suggestedId: string | null;
  alternativeId: string | null;
  dossierLabels: string[];
  deferred: string[];
  routes: string[];
};
export type SketchDecision = { design: StudioDesign } | { access: VisitorAccess } | { feature: StudioFeature } | { scaffold: { id: string; label: string } };

export function choicesFor(version: SiteVersion): SketchChoices {
  const saved = version.sketchChoices ?? { idea: version.prompt, requests: [] };
  if (saved.access) return saved;
  const access = [...saved.requests].reverse().map(explicitVisitorAccess).find(Boolean) ?? explicitVisitorAccess(saved.idea);
  return access ? { ...saved, access } : saved;
}

/** An immediate, clearly illustrative comparison until the live planner supplies the customer's copy. */
export function comparisonDraft(idea: string): StudioPageOutline | undefined {
  if (!/jämför|compar(?:e|ison)|betygsätt|betygssätt|rejta/iu.test(idea)) return undefined;
  const banks = /\bbank(?:e|en|er|erna)?\b/iu.test(idea);
  return {
    mode: "comparison", headline: banks ? "Vilken bank passar dig?" : "Jämför alternativen",
    intro: banks ? "Utforska bankerna sida vid sida och dela din egen erfarenhet." : "Utforska skillnaderna sida vid sida.",
    collectionTitle: banks ? "Jämför banker" : "Jämför alternativen",
    items: banks ? [
      { name: "Bank A", detail: "Vardagsärenden och betalkort" },
      { name: "Bank B", detail: "Sparande och digital service" },
      { name: "Bank C", detail: "Rådgivning och personliga möten" },
    ] : [
      { name: "Alternativ A", detail: "Det första exemplet i din jämförelse." },
      { name: "Alternativ B", detail: "Det andra exemplet i din jämförelse." },
    ],
  };
}

export function outlineFor(version: SiteVersion, sketch = choicesFor(version)): StudioPageOutline | undefined {
  return sketch.pageOutline ?? (version.content.kind === "custom" ? comparisonDraft([sketch.idea, ...sketch.requests].join(" ")) : undefined);
}

export function visitorContribution(text: string): string | null {
  if (/omdömen?|betygsätt|betygssätt|bankbetyg|rejta|recensera|reviews?|ratings?/iu.test(text)) return "lämna omdömen";
  if (/kommentera|skriva kommentarer|post comments/iu.test(text)) return "kommentera";
  return null;
}

export function explicitVisitorAccess(text: string): VisitorAccess | undefined {
  if (/(?:utan|inget|ingen|inte (?:ha|kräva)|behöver inte|slippa)\s+(?:att\s+)?(?:ett\s+)?(?:konto|inloggning|logga in)|anonymt|utan att behöva logga in/iu.test(text)) return "open";
  if (/inloggade|logga in|kräv(?:a|er)? (?:konto|inloggning)|med (?:ett )?konto/iu.test(text)) return "account";
  return undefined;
}

export function sketchOrder(version: SiteVersion, target: "site" | "app" | "auto" = "auto", includeOutline = true): GuidedBuildInput {
  const sketch = choicesFor(version);
  const scaffoldId = sketch.scaffold?.id ?? sketch.design?.scaffoldId;
  const siteType = Object.entries(SITE_TYPE_SCAFFOLD_IDS).find(([, id]) => id === scaffoldId)?.[0] as SiteTypeChoice | undefined;
  const included = new Set(sketch.features?.map((feature) => feature.id));
  if (sketch.access === "account" && !included.has("clerk-auth")) included.add("supabase-auth");
  if (sketch.access === "open") { included.delete("supabase-auth"); included.delete("clerk-auth"); }
  const choices: InitBuildChoices = {
    ...DEFAULT_INIT_BUILD_CHOICES,
    buildTarget: target === "site" ? "website" : target,
    siteType: siteType ?? "auto",
    ...(sketch.design && { variantId: sketch.design.id }),
    ...(included.size && { dossierIds: [...included] }),
    ...(sketch.access === "open" && { excludedDossierIds: ["supabase-auth", "clerk-auth"] }),
  };
  const visitorAction = visitorContribution([sketch.idea, ...sketch.requests].join(" ")) ?? "delta";
  const outline = includeOutline ? outlineFor(version, sketch) : undefined;
  const instructions = [
    sketch.idea,
    ...(outline ? [
      "Startsidan som kunden har sett i skissen: " + (sketch.headline ?? outline.headline) + ". " + outline.intro,
      outline.collectionTitle + ". " + (outline.mode === "comparison" ? "Låt besökaren välja två alternativ och jämföra dem." : "Låt besökaren utforska alternativen.") +
        " Dessa är illustrativa exempel: " + outline.items.map((item) => item.name + " – " + item.detail).join(" / ") +
        ". Märk exempeldata tydligt. Hitta inte på kundbetyg eller finansiella uppgifter.",
    ] : []),
    ...sketch.requests,
    ...(sketch.design ? [`Använd ${sketch.design.headingFont} för rubriker och ${sketch.design.bodyFont} för brödtext.`] : []),
    ...(sketch.headline ? [`Startsidan ska ha exakt rubriken ”${sketch.headline}”.`] : []),
    ...(sketch.access ? [sketch.access === "open"
      ? `Besökare får ${visitorAction} utan konto.`
      : `Besökare behöver logga in för att ${visitorAction}.`] : []),
  ];
  return { prompt: instructions.join("\n\n"), choices };
}

export const studioDraftKey = (ownerId: string | null) => ownerId
  ? `sajtmaskin:demo:sketch:v2:user:${encodeURIComponent(ownerId)}` : "sajtmaskin:demo:sketch:v2:guest";
export const studioLoginDraftKey = "sajtmaskin:demo:sketch:v2:login";
export const deliveryDraftKey = (projectId: string, ownerId: string) => `sajtmaskin:demo:init:${encodeURIComponent(ownerId)}:${encodeURIComponent(projectId)}`;
