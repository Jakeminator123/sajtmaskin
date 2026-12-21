"use client";

import { useId, useState, type CSSProperties } from "react";
import { ImageIcon, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { libraryItemId } from "@/lib/alina-library/contract";
import { SKETCH_EFFECTS, type LibrarySketch, type SketchPart } from "@/lib/alina-library/sketch/model";
import { sketchChildren, sketchRouteSections } from "@/lib/alina-library/sketch/operations";
import { readableInk, sketchPreviewTokens } from "@/lib/alina-library/sketch/tokens";
import { sectionLayout } from "@/lib/builder/preparation/sketch-sections";
import type { SourcePhoto } from "@/lib/builder/preparation/types";
import { SaasHero } from "@/lib/sajtmaskin-registry/blocks/saas-hero";
import { PricingSection } from "@/lib/sajtmaskin-registry/blocks/pricing-section";
import { FaqAccordion } from "@/lib/sajtmaskin-registry/blocks/faq-accordion";
import { RestaurantMenuList } from "@/lib/sajtmaskin-registry/blocks/restaurant-menu-list";
import { RestaurantMenuTabs } from "@/lib/sajtmaskin-registry/blocks/restaurant-menu-tabs";
import { cn } from "@/lib/utils";
import { formatAddressLine, type BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";

const groups = ["Första kategorin", "Andra kategorin"].map((title, i) => ({
  title, id: "group-" + i, dishes: [{ id: "dish-" + i, name: "Exempelrätt", price: "Pris" }],
}));

type StyleChoice = import("@/lib/builder/init-build-choices").StyleChoice;

// These are example treatments. Explicit tokens on the customer's sketch win.
const styleExamples = {
  auto: {},
  warm: { heading: "Georgia, serif", radius: "1.25rem", spacing: "regular", primary: "#924623", background: "#fff8ef" },
  corporate: { heading: "Arial, sans-serif", radius: "0.25rem", spacing: "compact", primary: "#183968", background: "#f6f9ff" },
  bold: { heading: "Impact, Arial Black, sans-serif", radius: "0.5rem", spacing: "regular", primary: "#5624cf", background: "#faf7ff" },
  editorial: { heading: "Georgia, serif", radius: "0px", spacing: "airy", primary: "#442939", background: "#faf8f3" },
  minimal: { heading: "system-ui, sans-serif", radius: "0.125rem", spacing: "airy", primary: "#222222", background: "#ffffff" },
} satisfies Record<StyleChoice, { heading?: string; radius?: string; spacing?: string; primary?: string; background?: string }>;

/** Preview copy drawn from the same company facts and answers as the first build. */
export type SectionExample = {
  description?: string; action?: string; items?: string[];
  photo?: { src: string; alt: string; placement?: "cover" | "arch" };
  art?: string;
};

function Block({ part, name, photos, business, layout, first, example }: {
  example?: SectionExample;
  first: boolean;
  layout: ReturnType<typeof sectionLayout>;
  part: SketchPart; name: string; photos: SourcePhoto[]; business?: BusinessFactsPersisted | null;
}) {
  const id = useId();
  const hero = photos.find((photo) => photo.hero);
  const heroUrl = hero?.url ?? example?.photo?.src;
  const cta = <Button asChild size="sm" className="h-auto max-w-full py-2 whitespace-normal" style={{ background: "var(--sketch-primary)", color: "var(--sketch-button-ink)" }}>
    <span>{example?.action ?? (part.slot === "kontakt" ? "Kontakta oss" : "Läs mer")}</span>
  </Button>;
  const source = part.source && libraryItemId(part.source);
  // External blocks stay references. Use the bundled hero for their opening section.
  const opening = layout === "kort" && (part.slot === "start" || (!part.slot && first));
  switch (opening && part.source?.registry !== "@sajtmaskin" && part.source?.registry !== "@shadcn" ? "@sajtmaskin/saas-hero" : source) {
    case "@sajtmaskin/saas-hero": {
      const layout = part.heroLayout ?? (heroUrl ? 0 : 2);
      const cover = !hero && example?.photo?.placement === "cover";
      const arch = !hero && example?.photo?.placement === "arch";
      const split = !cover && (layout === 0 || layout === 1);
      return <div className={cn("relative overflow-hidden", split && "grid grid-cols-[minmax(0,2fr)_1fr] items-stretch")}
        style={{ background: "linear-gradient(125deg, color-mix(in srgb, var(--sketch-primary) 7%, transparent), color-mix(in srgb, var(--sketch-accent) 15%, transparent))" }}>
        {cover && <div role="img" aria-label={example?.photo?.alt} className="absolute inset-0 bg-cover bg-center"
          style={{ backgroundImage: `linear-gradient(90deg,rgba(15,21,17,.88),rgba(15,21,17,.58) 58%,rgba(15,21,17,.12)),url("${heroUrl}")` }} />}
        <div className={cover ? "relative flex min-h-60 flex-col justify-end text-white [&_h1]:!text-white [&_[data-slot=badge]]:!text-white" : undefined}>
          <SaasHero title={part.title} eyebrow={name} description={example?.description} />
          <div className="px-6 pb-5 sm:px-8">{cta}</div>
        </div>
        {cover ? null : heroUrl ? <div role="img" aria-label={hero ? "Vald huvudbild" : example?.photo?.alt} className={cn("bg-cover bg-center", arch && "my-4 mr-4 rounded-b-xl rounded-t-[50%]", !split && "aspect-[3/1]")} style={{ backgroundImage: `url("${heroUrl}")` }} />
          : example?.art ? <iframe aria-hidden="true" tabIndex={-1} title="Illustration" sandbox=""
            className={cn("pointer-events-none h-full min-h-48 w-full border-0", !split && "min-h-28")} srcDoc={example.art} />
          : split ? <div aria-hidden="true" className="my-5 mr-5 grid place-items-center rounded-lg bg-[var(--sketch-primary)] text-4xl font-semibold text-[var(--sketch-button-ink)]">{name.slice(0, 1)}</div>
          : layout === 2 && <div aria-hidden="true" className="h-8 bg-[var(--sketch-accent)]" />}
      </div>;
    }
    case "@shadcn/accordion":
    case "@sajtmaskin/faq-accordion":
      return <FaqAccordion id={id} title={part.title} items={[{ question: "Exempelfråga", answer: "Här visas företagets svar." }]} />;
    case "@sajtmaskin/pricing-section":
      return <PricingSection title={part.title} tiers={["Första paketet", "Andra paketet"].map((name) => ({ name, price: "Pris" }))} />;
    case "@sajtmaskin/restaurant-menu-list":
      return <RestaurantMenuList title={part.title} groups={groups} />;
    case "@sajtmaskin/restaurant-menu-tabs":
      return <RestaurantMenuTabs title={part.title} categories={groups} />;
    case "@shadcn/button":
      return <section className="flex flex-wrap items-center justify-between gap-2 px-5"><h3>{part.title}</h3>{cta}</section>;
  }
  // Semicolon-separated entries are an example of the layout, never a source of confirmed facts.
  const items = example?.items ?? part.note?.split(";").map((s) => s.trim().split(/[.!?]\s+(?=\p{Lu})/u, 1)[0]).filter(Boolean) ?? [];
  if (layout === "kort" && items.length > 0 && (example?.items || items.length > 1)) return <section className="px-5">
    <h3 className="mb-3 text-lg font-semibold tracking-tight">{part.title}</h3>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3">
      {items.slice(0, 6).map((text, i) => <Card key={i} className="gap-2 p-4 text-sm shadow-none">
        <span aria-hidden="true" className="h-1 w-6 rounded-full bg-[var(--sketch-accent)]" />
        {text.replace(/^.*?:\s+/u, "").split(/\s+·\s+/u).map((line, n) =>
          <span key={n} className={n === 0 ? "font-semibold" : "text-xs opacity-80"}>{line}</span>)}
      </Card>)}
    </div>
  </section>;
  return <section className="px-5">
    <Card className="gap-2 border-current/15 bg-transparent p-4 text-inherit shadow-none">
      <h3 className="text-lg font-semibold tracking-tight">{part.title}</h3>
      {example?.description && <p className="text-sm leading-relaxed opacity-80">{example.description}</p>}
      {example?.action && layout === "kort" && <div>{cta}</div>}
      {part.note && layout === "kort" && <p className="text-sm leading-relaxed opacity-80">{part.note}</p>}
      {layout === "bildrutnät" && <div className="grid grid-cols-3 gap-2">
        {photos.length ? photos.map((photo) =>
          <span key={photo.sourceKey} className="aspect-[4/3] rounded-md bg-cover bg-center" style={{ backgroundImage: `url("${photo.url}")` }} />)
          : [1,2,3].map((n) => <span key={n} className="grid aspect-[4/3] place-items-center rounded-md bg-current/10"><ImageIcon aria-label="Bildplats" /></span>)}
      </div>}
      {layout === "kontakt" && <>
        {business && <p className="text-sm">{[business.contact.phone, business.contact.email, formatAddressLine(business.contact.address)].filter(Boolean).join(" · ")}</p>}
        <Button asChild size="sm" className="self-start" style={{ background: "var(--sketch-primary)", color: "var(--sketch-button-ink)" }}><span>Kontakta oss</span></Button>
      </>}
    </Card>
  </section>;
}

/** Render trusted local components only. A remote source is a reference, never executable code here. */
export function SketchSection({ sketch, part, photos = [], onEdit, business, galleryExcluded, first = false, example, styleChoice = "auto" }: {
  styleChoice?: StyleChoice;
  example?: SectionExample;
  first?: boolean;
  galleryExcluded?: boolean;
  business?: BusinessFactsPersisted | null;
  sketch: LibrarySketch; part: SketchPart; photos?: SourcePhoto[]; onEdit?: (part: SketchPart) => void;
}) {
  const { tokens, dark } = sketchPreviewTokens(sketch.tokens, part.tokens);
  const treatment = styleChoice === "auto" ? undefined : styleExamples[styleChoice];
  const density = sketch.tokens.density ?? treatment?.spacing;
  const background = tokens["--background"] ?? (dark ? "#18181b" : treatment?.background ?? "#ffffff");
  const ink = readableInk(background, dark ? "light" : "dark");
  const primary = tokens["--primary"] ?? (dark ? ink : treatment?.primary ?? ink);
  const style = {
    "--sketch-primary": primary, "--sketch-button-ink": readableInk(primary, dark ? "dark" : "light"),
    "--sketch-accent": tokens["--accent"] ?? primary, "--font-heading": tokens["--font-heading"] ?? treatment?.heading ?? "inherit",
    "--radius": tokens["--radius"] ?? treatment?.radius ?? "0.75rem", background, color: ink, fontFamily: tokens["--font-sans"],
  } as CSSProperties;
  const children = sketchChildren(sketch, part.id);
  const active = sketch.tokens.motion !== "off" ? [part, ...children].flatMap((p) => p.effects.filter((e) => e.enabled)) : [];
  const layout = sectionLayout(part, galleryExcluded);
  const detail = part.slot !== "start" && example?.photo;
  const source = part.source ? libraryItemId(part.source) : "shadcn · " + layout;
  return <div style={style} className={cn("min-w-0 overflow-hidden break-words [overflow-wrap:anywhere] [&_section>div>div.space-y-8]:!space-y-3 [&_section_.space-y-5]:!space-y-2 [&_h1]:font-[family-name:var(--font-heading)] [&_h2]:font-[family-name:var(--font-heading)] [&_h3]:font-[family-name:var(--font-heading)] [&_section]:!py-5 [&_h1]:!text-3xl [&_h2]:!text-xl [&_p]:!text-sm [&_p]:!text-inherit [&_[data-slot=badge]]:!bg-transparent [&_[data-slot=badge]]:!text-inherit [&_[data-slot=card]]:!rounded-[var(--radius)] [&_[data-slot=card]]:!border-current/20 [&_[data-slot=card]]:!bg-transparent [&_[data-slot=card]]:!text-inherit",
    styleChoice === "auto" && sketch.tokens.fontHeading === "Georgia" && "[&_h1]:!font-normal [&_h2]:!font-normal",
    styleChoice === "bold" && "[&_h1]:!text-4xl [&_h1]:!font-black [&_h2]:!font-extrabold",
    styleChoice === "editorial" && "[&_h1]:!font-normal [&_h2]:!font-normal [&_h1]:!tracking-tight",
    density === "airy" && "[&_section]:!py-9", density === "compact" && "[&_section]:!py-2",
    active.some((e) => e.id === "hover-motion") && "motion-safe:transition-transform motion-safe:hover:-translate-y-1",
    active.some((e) => e.id === "scroll-reveal") && "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-700")}>
    <div className={detail ? "grid grid-cols-[1fr_minmax(0,2fr)] items-stretch" : "contents"}>
      {detail && <div role="img" aria-label={detail.alt} className="min-h-28 bg-cover bg-center"
        style={{ backgroundImage: `url("${detail.src}")` }} />}
      <Block example={example} first={first} part={part} name={sketch.name} photos={photos} business={business} layout={layout} />
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-xs">
      <details className="min-w-0">
        <summary className="cursor-pointer opacity-70">{part.source && part.source.registry !== "@sajtmaskin" ? "Förenklad vy" : "Byggblock"}</summary>
        <span className="block py-1">{source}</span>
      </details>
      {children.map((child) => <span key={child.id}>{child.title}{child.source && " · " + libraryItemId(child.source)}</span>)}
      {active.map((effect, i) => <span key={i}>{SKETCH_EFFECTS[effect.id].label}</span>)}
      {part.note && <details><summary className="cursor-pointer">Anvisning</summary><p className="max-w-prose py-2">{part.note}</p></details>}
      {onEdit && <Button type="button" variant="outline" size="xs" className="ml-auto bg-transparent text-inherit" onClick={() => onEdit(part)}
        aria-label={`Redigera ${part.title}`}><Pencil /> Redigera</Button>}
    </div>
  </div>;
}

export function SketchSite({ sketch, photos, onEdit, business, galleryExcluded, route = "/", onRoute, fill = false, examples, styleChoice }: {
  styleChoice?: StyleChoice;
  examples?: Readonly<Record<string, SectionExample>>;
  fill?: boolean;
  galleryExcluded?: boolean;
  business?: BusinessFactsPersisted | null;
  sketch: LibrarySketch; photos?: SourcePhoto[]; onEdit?: (part: SketchPart) => void;
  route?: string; onRoute?: (path: string) => void;
}) {
  const [selected, setSelected] = useState(route);
  const current = onRoute ? route : selected;
  const page = sketch.routes.some((r) => r.path === current) ? current : "/";
  const loose = sketch.parts.filter((p) => !p.parentId && p.kind !== "section" && (p.route === "*" || p.route === page));
  return <div className={cn("min-w-0 overflow-hidden rounded-xl border", fill && "flex min-h-0 flex-1 flex-col")} aria-label="Visuell skiss" role="group">
    {sketch.routes.length > 1 && <div className="flex flex-wrap gap-1 p-2">
      {sketch.routes.map((r) => <Button key={r.path} type="button" size="xs" variant={r.path === page ? "default" : "ghost"}
        aria-pressed={r.path === page} onClick={() => (onRoute ?? setSelected)(r.path)}>{r.title}</Button>)}
    </div>}
    <div key={page} className={cn("divide-y overflow-y-auto", fill ? "min-h-0 flex-1" : "max-h-[58dvh]")}>
      {sketchRouteSections(sketch, page).map((part, index) => <SketchSection key={part.id} styleChoice={styleChoice} first={index === 0} example={examples?.[part.id]} sketch={sketch} part={part} photos={photos} business={business}
        galleryExcluded={galleryExcluded} onEdit={onEdit} />)}
    </div>
    {loose.length > 0 && <p className="p-3 text-xs">{loose.map((p) =>
      p.title + (p.hard ? " (kopplas senare)" : p.kind === "effect" && (sketch.tokens.motion === "off" || !p.effects.some((e) => e.enabled)) ? " (av)" : "")).join(" · ")}</p>}
  </div>;
}
