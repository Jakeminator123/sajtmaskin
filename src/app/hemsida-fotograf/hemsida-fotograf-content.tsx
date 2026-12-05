import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-fotograf" as const;

export function HemsidaFotografContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
