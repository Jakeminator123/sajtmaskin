import {
  IndustryLandingContent,
} from "@/lib/seo-landing-pages/industry-landing";

const SLUG = "hemsida-konsult" as const;

export function HemsidaKonsultContent() {
  return <IndustryLandingContent slug={SLUG} />;
}
