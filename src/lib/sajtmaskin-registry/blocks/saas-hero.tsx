import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ArrowRight, CheckCircle2 } from "lucide-react";

type Metric = { label: string; value: string };
type Link = { label: string; href: string };

type SaasHeroProps = {
  id?: string;
  title: string;
  description?: string;
  eyebrow?: string;
  primaryAction?: Link;
  secondaryAction?: Link;
  highlights?: Metric[];
  preview?: { title: string; description?: string; badge?: string; stats?: Metric[]; features?: string[] };
};

/** Hero section with a second column for customer-supplied product details. */
export function SaasHero({
  id, title, description, eyebrow, primaryAction, secondaryAction, highlights = [], preview,
}: SaasHeroProps) {
  return (
    <section id={id} data-sajtmaskin-registry-section="@sajtmaskin/saas-hero" className="px-6 py-20 sm:px-8 lg:py-28">
      <div className={preview
        ? "mx-auto grid max-w-6xl gap-14 lg:grid-cols-[1.05fr_0.95fr] lg:items-center"
        : "mx-auto max-w-6xl"}>
        <div className="min-w-0 space-y-8">
          {eyebrow && (
            <Badge className="rounded-full bg-primary/15 px-3 py-1 text-primary">{eyebrow}</Badge>
          )}
          <div className="space-y-5">
            <h1 data-sajtmaskin-registry-content className="max-w-3xl break-words text-5xl font-semibold tracking-tight sm:text-6xl">
              {title}
            </h1>
            {description && <p className="max-w-2xl text-lg leading-8 text-muted-foreground sm:text-xl">{description}</p>}
          </div>
          {(primaryAction || secondaryAction) && (
            <div className="flex flex-col gap-3 sm:flex-row">
              {primaryAction && (
                <Button asChild size="lg" className="rounded-full px-7">
                  <a href={primaryAction.href}>{primaryAction.label} <ArrowRight aria-hidden="true" className="ml-2 size-4" /></a>
                </Button>
              )}
              {secondaryAction && (
                <Button asChild size="lg" variant="outline" className="rounded-full px-7">
                  <a href={secondaryAction.href}>{secondaryAction.label}</a>
                </Button>
              )}
            </div>
          )}
          {highlights.length > 0 && (
            <dl className="grid gap-4 sm:grid-cols-3">
              {highlights.map(({ label, value }) => (
                <div key={label} className="min-w-0 rounded-2xl border bg-card/70 p-4">
                  <dt className="break-words text-xs uppercase tracking-[0.16em] text-muted-foreground">{label}</dt>
                  <dd className="mt-2 break-words text-lg font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {preview && (
          <Card className="min-w-0 overflow-hidden rounded-4xl border-primary/20 bg-card/90 shadow-2xl shadow-primary/10">
            <CardHeader className="border-b bg-background/40 p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium">{preview.title}</h2>
                  {preview.description && <p className="text-sm text-muted-foreground">{preview.description}</p>}
                </div>
                {preview.badge && <Badge variant="secondary">{preview.badge}</Badge>}
              </div>
            </CardHeader>
            <CardContent className="space-y-5 p-6">
              {!!preview.stats?.length && (
                <dl className="grid gap-4 sm:grid-cols-3">
                  {preview.stats.map(({ label, value }) => (
                    <div key={label} className="min-w-0 rounded-2xl border bg-secondary/75 p-4">
                      <dt className="break-words text-xs uppercase tracking-[0.16em] text-muted-foreground">{label}</dt>
                      <dd className="mt-2 break-words text-xl font-semibold">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {!!preview.features?.length && (
                <ul className="space-y-3">
                  {preview.features.map((feature) => (
                    <li key={feature} className="flex items-center gap-3 rounded-2xl bg-secondary/70 px-4 py-3 text-sm">
                      <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-primary" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </section>
  );
}
