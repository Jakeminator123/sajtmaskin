import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-hantverkare" as const;

export function HemsidaHantverkareContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
