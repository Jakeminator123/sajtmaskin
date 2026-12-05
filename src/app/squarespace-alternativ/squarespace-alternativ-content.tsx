import {
  ComparisonLandingContent,
  readyRelatedSeoLandingSlugs,
} from "@/lib/seo-landing-pages/comparison-landing";

const SLUG = "squarespace-alternativ" as const;
export { readyRelatedSeoLandingSlugs };

export function SquarespaceAlternativContent() {
  return <ComparisonLandingContent slug={SLUG} />;
}
