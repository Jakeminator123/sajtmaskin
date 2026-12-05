import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getSeoLandingEntry, SEO_LANDING_CTA_HREF, type SeoLandingSlug } from "./registry";

/** Primary CTA on the SEO landing pages; defaults to the shared builder entry. */
export function CtaButton({
  href = SEO_LANDING_CTA_HREF,
  children,
}: {
  href?: string;
  children: ReactNode;
}) {
  return (
    <Button
      asChild
      size="lg"
      className="btn-3d btn-glow bg-primary px-8 text-base font-medium text-primary-foreground shadow-lg shadow-primary/25 hover:bg-primary-hover"
    >
      <Link href={href}>
        {children}
        <ArrowRight className="ml-1 h-4 w-4" />
      </Link>
    </Button>
  );
}

/** Text link to a related SEO landing page, titled from the registry. */
export function RelatedLink({ slug }: { slug: SeoLandingSlug }) {
  const related = getSeoLandingEntry(slug);
  return (
    <Link
      href={`/${slug}`}
      className="text-sm text-foreground/90 underline-offset-4 hover:text-foreground hover:underline"
    >
      {related.title}
    </Link>
  );
}
