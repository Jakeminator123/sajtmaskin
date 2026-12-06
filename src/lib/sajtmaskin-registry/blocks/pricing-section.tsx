import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Check } from "lucide-react";

type PricingTier = {
  name: string;
  price: string;
  description?: string;
  features?: string[];
  featured?: boolean;
  badge?: string;
  action?: { label: string; href: string };
};

type PricingSectionProps = {
  id?: string;
  title: string;
  description?: string;
  eyebrow?: string;
  tiers: PricingTier[];
};

function PricingCard({ name, price, description, features = [], featured, badge, action }: PricingTier) {
  return (
    <Card className={featured ? "rounded-[1.6rem] border-primary/35 bg-card shadow-lg shadow-primary/10" : "rounded-[1.6rem] border bg-card/80"}>
      <CardHeader className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle><h3 className="text-xl">{name}</h3></CardTitle>
          {badge && <Badge>{badge}</Badge>}
        </div>
        <div>
          <p data-sajtmaskin-registry-content className="break-words text-4xl font-semibold tracking-tight">{price}</p>
          {description && <p className="mt-2 text-sm leading-7 text-muted-foreground">{description}</p>}
        </div>
      </CardHeader>
      {features.length > 0 && (
        <CardContent>
          <ul className="space-y-3">
            {features.map((feature) => (
              <li key={feature} className="flex items-center gap-3 text-sm">
                <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      )}
      {action && (
        <CardFooter>
          <Button asChild className="w-full rounded-full" variant={featured ? "default" : "outline"}>
            <a data-sajtmaskin-registry-link href={action.href}>{action.label}</a>
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

export function PricingSection({ id = "pricing", title, description, eyebrow, tiers }: PricingSectionProps) {
  return (
    <section id={id} data-sajtmaskin-registry-section="@sajtmaskin/pricing-section" className="bg-secondary/45 px-6 py-20 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-10">
        <div className="max-w-2xl space-y-3">
          {eyebrow && <Badge variant="secondary">{eyebrow}</Badge>}
          <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h2>
          {description && <p className="text-lg leading-8 text-muted-foreground">{description}</p>}
        </div>
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {tiers.map((tier) => <PricingCard key={tier.name} {...tier} />)}
        </div>
      </div>
    </section>
  );
}
