import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-fastighetsskotsel" as const;

export function HemsidaFastighetsskotselContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
