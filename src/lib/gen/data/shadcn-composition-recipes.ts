import { isTermFullyNegated } from "@/lib/builder/prompt-negation";
import type { DesignComposition } from "@/lib/builder/design-plan";
import type { ShadcnUiRecipe } from "./shadcn-ui-recipes";
type SectionNeed = NonNullable<DesignComposition["sectionNeeds"]>[number];

export type RecipeMaterial = {
  kind?: NonNullable<SectionNeed["material"]>;
  media?: "none" | "slot" | "image" | "portrait" | "landscape" | "square";
  textSpace?: "short" | "long";
  density?: "airy" | "compact";
  mobile?: "single-column" | "stack" | "horizontal-scroll";
  previewUrl?: string;
};

export type CompositionRecipeItem = Pick<ShadcnUiRecipe,
  "name" | "title" | "description" | "source" | "itemType" | "dependencies" | "registryDependencies"
> & {
  groups?: readonly string[];
  toolkit?: boolean;
  material?: RecipeMaterial;
};

export type RecipeSelection = RecipeMaterial & {
  section: string;
  route?: string | null;
  hasImages: boolean;
  avoidImages: boolean;
  toolkit?: boolean;
};

const capabilityAliases: Record<string, RegExp> = {
  booking: /(?<!\p{L})(?:booking|reservation|appointment|bokning|boka)\p{L}*/iu,
  "contact-form": /(?<![\p{L}-])(?:(?:(?:contact|quote|booking|inquiry|enquiry)[ -])?forms?(?![- ]free\b|\s+of\b)|\p{L}*formulär(?:et|en|ets|ens|s)?)(?!\p{L})/iu,
  "newsletter-subscribe": /(?<!\p{L})(?:newsletter|nyhetsbrev|subscribe)\p{L}*/iu,
  "testimonials-section": /(?<!\p{L})(?:testimonial|review|ratings?|star score|recension|omdöme)\p{L}*/iu,
  "gallery-lightbox": /(?<!\p{L})(?:gallery|galleri|lightbox)\p{L}*/iu,
  ecommerce: /(?<!\p{L})(?:ecommerce|e-commerce|cart|checkout|storefront|kundvagn|varukorg)\p{L}*/iu,
  "video-embed": /(?<!\p{L})(?:video player|video embed|videospelare)\p{L}*/iu,
  motion: /(?<!\p{L})(?:auto.scroll|autoplay|animation|parallax)\p{L}*/iu,
};

export function descriptionRespectsRecipeExclusions(
  text: string, exclusions: ReadonlySet<string>,
): boolean {
  return [...exclusions].every((capability) => {
    const pattern = capabilityAliases[capability];
    return !pattern || !pattern.test(text) || isTermFullyNegated(text, pattern);
  });
}
