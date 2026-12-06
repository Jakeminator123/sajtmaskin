import {
  IndustryLandingContent,
  readyRelatedSeoLandingSlugs,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-frisor" as const;
export { readyRelatedSeoLandingSlugs };

export function HemsidaFrisorContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
