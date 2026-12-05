import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-restaurang" as const;

export function HemsidaRestaurangContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
