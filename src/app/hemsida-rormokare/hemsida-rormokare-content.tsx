import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-rormokare" as const;

export function HemsidaRormokareContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
