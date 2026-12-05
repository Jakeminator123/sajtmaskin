import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-skonhetssalong" as const;

export function HemsidaSkonhetssalongContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
