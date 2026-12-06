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

/** Declared material wins; otherwise read media, text space, density and mobile behavior from the description. */
export function materialFromDescription(item: CompositionRecipeItem): RecipeMaterial {
  const text = [item.title, item.description].filter(Boolean).join(" ");
  const media =
    /\b(?:text-only|without (?:photos|images)|image-free|no (?:photos|images))\b/iu.test(text) ? "none" :
    /\b(?:portrait|(?:tall|vertical) (?:photo\w*|imag\w*))\b/iu.test(text) ? "portrait" :
    /\b(?:aspect-video|landscape|wide (?:media|photo\w*|imag\w*))\b/iu.test(text) ? "landscape" :
    /\bsquare (?:photo\w*|imag\w*|media)\b/iu.test(text) ? "square" :
    /\b(?:image|images|imagery|photo|photos|photography|avatars?|screenshots?)\b/iu.test(text) ? "image" : undefined;
  const textSpace =
    /\b(?:long (?:headlines?|titles?|copy)|long-form|generous (?:text|copy))\b/iu.test(text) ? "long" :
    /\bshort (?:headlines?|titles?|copy)\b/iu.test(text) ? "short" : undefined;
  const density =
    /\b(?:compact|dense|condensed)\b/iu.test(text) ? "compact" :
    /\b(?:spacious|airy|generous whitespace)\b/iu.test(text) ? "airy" : undefined;
  const mobile =
    /\b(?:single.column|en kolumn)(?: layout)? (?:on|på) mobil/iu.test(text) ? "single-column" :
    /\b(?:stack(?:ed|s)? on (?:mobile|small screens)|stacked on phones)\b/iu.test(text) ? "stack" :
    /\b(?:horizontal(?:ly)? (?:scrol\w*|carousel)|free.scrolling carousel)\b/iu.test(text) ? "horizontal-scroll" : undefined;
  const kind =
    /\b(?:audio player|audio clips?|waveform|sound clips?)\b/iu.test(text) ? "audio" :
    /\b(?:video player|video clips?|video comparison)\b/iu.test(text) ? "video" :
    /\b(?:diagram|schematic|flowchart)\b/iu.test(text) ? "diagram" :
    /\b(?:charts?|data tables?|datasets?|metrics)\b/iu.test(text) ? "data" :
    /\b(?:photos?|photography)\b/iu.test(text) ? "photo" :
    media === "none" && textSpace ? "type" : undefined;
  return { kind, media, textSpace, density, mobile, ...item.material };
}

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
