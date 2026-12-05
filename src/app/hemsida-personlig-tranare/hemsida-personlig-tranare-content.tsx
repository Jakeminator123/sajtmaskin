import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-personlig-tranare" as const;

export function HemsidaPersonligTranareContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
