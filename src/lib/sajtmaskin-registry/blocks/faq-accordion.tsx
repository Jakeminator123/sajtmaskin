import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

type FaqAccordionProps = {
  id?: string;
  title: string;
  description?: string;
  eyebrow?: string;
  items: Array<{ question: string; answer: string }>;
};

export function FaqAccordion({ id = "faq", title, description, eyebrow, items }: FaqAccordionProps) {
  return (
    <section id={id} data-sajtmaskin-registry-section="@sajtmaskin/faq-accordion" className="px-6 py-20 sm:px-8">
      <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-[0.85fr_1.15fr]">
        <div className="space-y-3">
          {eyebrow && <Badge variant="secondary">{eyebrow}</Badge>}
          <h2 className="text-3xl font-semibold tracking-tight">{title}</h2>
          {description && <p className="text-lg leading-8 text-muted-foreground">{description}</p>}
        </div>
        <Card className="min-w-0 rounded-[1.8rem] border bg-card/80 p-2">
          <CardContent className="p-3">
            <Accordion type="single" collapsible className="w-full">
              {items.map(({ question, answer }, index) => (
                <AccordionItem key={question} value={`item-${index}`}>
                  <AccordionTrigger className="text-left text-base">
                    <span data-sajtmaskin-registry-content>{question}</span>
                  </AccordionTrigger>
                  <AccordionContent className="text-sm leading-7 text-muted-foreground">{answer}</AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
