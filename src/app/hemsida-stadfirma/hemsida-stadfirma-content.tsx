import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-stadfirma" as const;

export function HemsidaStadfirmaContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
